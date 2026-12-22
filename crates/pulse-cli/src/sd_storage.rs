//! 零外部依赖块存储文件后端（供 SDIO `--sd-image <PATH>` 持久化挂载）。

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use pulse_sim::ext_bus::BlockStorageBackend;

const SECTOR_SIZE: usize = 512;
const MIN_IMAGE_BYTES: usize = 64 * 1024;

pub(crate) struct FileBlockStorage {
    name: String,
    path: PathBuf,
    file: File,
    capacity: usize,
}

impl FileBlockStorage {
    pub fn open_or_create(path: &Path, default_bytes: usize) -> Result<Self, String> {
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .map_err(|e| format!("Failed opening SD image '{}': {e}", path.display()))?;

        let meta_len = file
            .metadata()
            .map_err(|e| format!("Failed stating SD image '{}': {e}", path.display()))?
            .len() as usize;

        let target = if meta_len == 0 {
            let aligned = (default_bytes + SECTOR_SIZE - 1) & !(SECTOR_SIZE - 1);
            aligned.max(MIN_IMAGE_BYTES)
        } else {
            let aligned = (meta_len + SECTOR_SIZE - 1) & !(SECTOR_SIZE - 1);
            aligned.max(MIN_IMAGE_BYTES)
        };

        if meta_len < target {
            file.set_len(target as u64)
                .map_err(|e| format!("Failed sizing SD image '{}': {e}", path.display()))?;
            let _ = file.flush();
        }

        let name = format!("file:{}", path.display());
        eprintln!(
            "SD image mounted: {} ({} bytes, {} sectors)",
            path.display(),
            target,
            target / SECTOR_SIZE
        );
        Ok(Self {
            name,
            path: path.to_path_buf(),
            file,
            capacity: target,
        })
    }
}

impl BlockStorageBackend for FileBlockStorage {
    fn name(&self) -> &str {
        &self.name
    }

    fn capacity_bytes(&self) -> usize {
        self.capacity
    }

    fn read_block(&mut self, lba: u32, buf: &mut [u8]) -> bool {
        let offset = (lba as u64).saturating_mul(SECTOR_SIZE as u64);
        let len = buf.len().min(SECTOR_SIZE);
        if offset.saturating_add(len as u64) > self.capacity as u64 {
            return false;
        }
        if self.file.seek(SeekFrom::Start(offset)).is_err() {
            return false;
        }
        if self.file.read_exact(&mut buf[..len]).is_err() {
            return false;
        }
        if len < buf.len() {
            buf[len..].fill(0);
        }
        true
    }

    fn write_block(&mut self, lba: u32, data: &[u8]) -> bool {
        let offset = (lba as u64).saturating_mul(SECTOR_SIZE as u64);
        let len = data.len().min(SECTOR_SIZE);
        if offset.saturating_add(len as u64) > self.capacity as u64 {
            return false;
        }
        if self.file.seek(SeekFrom::Start(offset)).is_err() {
            return false;
        }
        self.file.write_all(&data[..len]).is_ok()
    }

    fn flush(&mut self) {
        let _ = self.file.flush();
        let _ = self.file.sync_data();
    }

    fn state_summary(&self) -> String {
        format!(
            "path={};sectors={}",
            self.path.display(),
            self.capacity / SECTOR_SIZE
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_block_storage_persists_across_reopen() {
        let pid = std::process::id();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("pulse_sd_test_{pid}_{nanos}.img"));

        {
            let mut store = FileBlockStorage::open_or_create(&path, 64 * 1024).unwrap();
            assert_eq!(store.capacity_bytes(), 64 * 1024);
            let mut sector = [0u8; 512];
            sector[0..8].copy_from_slice(b"PULSE_SD");
            sector[510] = 0x55;
            sector[511] = 0xAA;
            assert!(store.write_block(3, &sector));
            store.flush();
        }

        {
            let mut reopened = FileBlockStorage::open_or_create(&path, 64 * 1024).unwrap();
            let mut readback = [0u8; 512];
            assert!(reopened.read_block(3, &mut readback));
            assert_eq!(&readback[0..8], b"PULSE_SD");
            assert_eq!(&readback[510..512], &[0x55, 0xAA]);
            // Out-of-range block fails gracefully
            assert!(!reopened.read_block(10_000, &mut readback));
        }

        let _ = std::fs::remove_file(&path);
    }
}
