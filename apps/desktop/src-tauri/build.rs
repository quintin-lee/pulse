use std::path::Path;

fn watch_dir(dir: &Path) {
    println!("cargo:rerun-if-changed={}", dir.display());
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            watch_dir(&path);
        } else {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
}

fn main() {
    // 确保前端 dist/ 中新增或更新的板卡、示例与资源必然触发 Tauri 重新嵌入，避免 Cargo 缓存旧前端产物
    let dist_dir = Path::new("../dist");
    if dist_dir.exists() {
        watch_dir(dist_dir);
    } else {
        println!("cargo:rerun-if-changed=../dist");
    }
    tauri_build::build();
}
