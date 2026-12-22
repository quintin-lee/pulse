//! 原生动态库外设插件加载器（零外部依赖）。
//!
//! 非 `wasm32` 目标使用标准系统 FFI（Unix `dlopen`/`dlsym`/`dlclose`/`dlerror`；
//! Windows `LoadLibraryW`/`GetProcAddress`/`FreeLibrary`）运行时加载 `.so`/`.dylib`/`.dll`；
//! `wasm32` 目标返回清晰错误提示，引导改用声明式 JSON 或前端 JS 插件。

use std::path::Path;

use pulse_core::bus::BusPeripheral;
use pulse_core::ext_bus::{CanNode, PinDevice32, SpiSlave, UartDevice};
use pulse_core::i2c_bus::I2cSlave;

/// 已成功加载并实例化的原生动态库外设插件
pub enum LoadedNativePlugin {
    Bus {
        name: String,
        device: Box<dyn BusPeripheral>,
    },
    I2c {
        name: String,
        slave: Box<dyn I2cSlave>,
    },
    Spi {
        name: String,
        slave: Box<dyn SpiSlave>,
    },
    Uart {
        name: String,
        device: Box<dyn UartDevice>,
    },
    Can {
        name: String,
        node: Box<dyn CanNode>,
    },
    Pin32 {
        name: String,
        device: Box<dyn PinDevice32>,
    },
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use std::ffi::{c_char, c_int, c_void};
    use std::path::Path;
    use std::sync::Arc;

    use pulse_core::plugin::abi::{
        CAbiBusPeripheral, CAbiCanNode, CAbiI2cSlave, CAbiPinDevice32, CAbiSpiSlave,
        CAbiUartDevice, PulsePluginDescriptor, PulsePluginDescriptorV2, PulsePluginEntryFn,
        PulsePluginEntryFnV2, PULSE_PLUGIN_ABI_VERSION, PULSE_PLUGIN_ABI_VERSION_V2,
        PULSE_PLUGIN_ENTRY_SYMBOL, PULSE_PLUGIN_ENTRY_SYMBOL_V2, PULSE_PLUGIN_KIND_BUS,
        PULSE_PLUGIN_KIND_CAN, PULSE_PLUGIN_KIND_I2C, PULSE_PLUGIN_KIND_PIN32,
        PULSE_PLUGIN_KIND_SPI, PULSE_PLUGIN_KIND_UART,
    };

    use super::LoadedNativePlugin;

    #[cfg(unix)]
    struct SharedLibrary {
        handle: *mut c_void,
    }

    #[cfg(unix)]
    // SAFETY: 动态库句柄仅在加载/析构时操作，不共享可变全局状态。
    unsafe impl Send for SharedLibrary {}
    #[cfg(unix)]
    unsafe impl Sync for SharedLibrary {}

    #[cfg(unix)]
    extern "C" {
        fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        fn dlclose(handle: *mut c_void) -> c_int;
        fn dlerror() -> *const c_char;
    }

    #[cfg(unix)]
    impl SharedLibrary {
        fn open(path: &Path) -> Result<Self, String> {
            use std::ffi::CString;
            use std::os::unix::ffi::OsStrExt;

            let c_path = CString::new(path.as_os_str().as_bytes())
                .map_err(|_| format!("插件路径包含 NUL 字节: {}", path.display()))?;
            #[cfg(target_os = "macos")]
            const FLAGS: c_int = 0x2 | 0x4; // RTLD_NOW | RTLD_LOCAL
            #[cfg(not(target_os = "macos"))]
            const FLAGS: c_int = 0x2; // RTLD_NOW | RTLD_LOCAL (0)

            let handle = unsafe { dlopen(c_path.as_ptr(), FLAGS) };
            if handle.is_null() {
                let err = unsafe { dlerror() };
                let msg = if err.is_null() {
                    "未知 dlopen 错误".to_string()
                } else {
                    unsafe { std::ffi::CStr::from_ptr(err) }
                        .to_string_lossy()
                        .into_owned()
                };
                return Err(format!("加载外设动态库失败 ({}): {msg}", path.display()));
            }
            Ok(Self { handle })
        }

        fn symbol(&self, name_with_nul: &[u8]) -> Result<*mut c_void, String> {
            let ptr = unsafe { dlsym(self.handle, name_with_nul.as_ptr() as *const c_char) };
            if ptr.is_null() {
                let sym = String::from_utf8_lossy(&name_with_nul[..name_with_nul.len() - 1]);
                return Err(format!("动态库缺少入口符号 {sym}"));
            }
            Ok(ptr)
        }
    }

    #[cfg(unix)]
    impl Drop for SharedLibrary {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    let _ = dlclose(self.handle);
                }
                self.handle = std::ptr::null_mut();
            }
        }
    }

    #[cfg(windows)]
    struct SharedLibrary {
        handle: *mut c_void,
    }

    #[cfg(windows)]
    unsafe impl Send for SharedLibrary {}
    #[cfg(windows)]
    unsafe impl Sync for SharedLibrary {}

    #[cfg(windows)]
    extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const i8) -> *mut c_void;
        fn FreeLibrary(h_lib_module: *mut c_void) -> i32;
    }

    #[cfg(windows)]
    impl SharedLibrary {
        fn open(path: &Path) -> Result<Self, String> {
            use std::os::windows::ffi::OsStrExt;
            let wide: Vec<u16> = path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let handle = unsafe { LoadLibraryW(wide.as_ptr()) };
            if handle.is_null() {
                return Err(format!(
                    "LoadLibraryW 加载外设动态库失败: {}",
                    path.display()
                ));
            }
            Ok(Self { handle })
        }

        fn symbol(&self, name_with_nul: &[u8]) -> Result<*mut c_void, String> {
            let ptr = unsafe { GetProcAddress(self.handle, name_with_nul.as_ptr() as *const i8) };
            if ptr.is_null() {
                let sym = String::from_utf8_lossy(&name_with_nul[..name_with_nul.len() - 1]);
                return Err(format!("动态库缺少入口符号 {sym}"));
            }
            Ok(ptr)
        }
    }

    #[cfg(windows)]
    impl Drop for SharedLibrary {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    let _ = FreeLibrary(self.handle);
                }
                self.handle = std::ptr::null_mut();
            }
        }
    }

    pub fn load_native_plugin_from_path(
        path: &Path,
        spec: &str,
    ) -> Result<LoadedNativePlugin, String> {
        let lib = Arc::new(SharedLibrary::open(path)?);
        let keep_alive: Arc<dyn std::any::Any + Send + Sync> = lib.clone();

        // 优先探测 C-ABI v2（SPI / UART / CAN / Pin32）
        if let Ok(entry_ptr) = lib.symbol(PULSE_PLUGIN_ENTRY_SYMBOL_V2) {
            let entry: PulsePluginEntryFnV2 = unsafe { std::mem::transmute(entry_ptr) };
            let desc_ptr = unsafe { entry() };
            if desc_ptr.is_null() {
                return Err(format!(
                    "插件入口 pulse_peripheral_plugin_v2 返回空描述符 ({})",
                    path.display()
                ));
            }
            let desc: &PulsePluginDescriptorV2 = unsafe { &*desc_ptr };
            if desc.abi_version != PULSE_PLUGIN_ABI_VERSION_V2 {
                return Err(format!(
                    "外设插件 ABI v2 版本不兼容: 插件={} 核心={}",
                    desc.abi_version, PULSE_PLUGIN_ABI_VERSION_V2
                ));
            }
            let name = if !desc.name_ptr.is_null() && desc.name_len > 0 {
                let bytes = unsafe { std::slice::from_raw_parts(desc.name_ptr, desc.name_len) };
                String::from_utf8_lossy(bytes).into_owned()
            } else {
                path.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("native-plugin-v2")
                    .to_string()
            };
            return match desc.plugin_kind {
                PULSE_PLUGIN_KIND_SPI => {
                    if desc.spi_vtable.is_null() {
                        return Err(format!("SPI 插件 {name} 缺少 spi_vtable"));
                    }
                    let vt = unsafe { &*desc.spi_vtable };
                    let inst = unsafe { (vt.create)(spec.as_ptr(), spec.len()) };
                    let slave = unsafe {
                        CAbiSpiSlave::from_raw(name.clone(), inst, vt, Some(keep_alive))?
                    };
                    Ok(LoadedNativePlugin::Spi {
                        name,
                        slave: Box::new(slave),
                    })
                }
                PULSE_PLUGIN_KIND_UART => {
                    if desc.uart_vtable.is_null() {
                        return Err(format!("UART 插件 {name} 缺少 uart_vtable"));
                    }
                    let vt = unsafe { &*desc.uart_vtable };
                    let inst = unsafe { (vt.create)(spec.as_ptr(), spec.len()) };
                    let device = unsafe {
                        CAbiUartDevice::from_raw(name.clone(), inst, vt, Some(keep_alive))?
                    };
                    Ok(LoadedNativePlugin::Uart {
                        name,
                        device: Box::new(device),
                    })
                }
                PULSE_PLUGIN_KIND_CAN => {
                    if desc.can_vtable.is_null() {
                        return Err(format!("CAN 插件 {name} 缺少 can_vtable"));
                    }
                    let vt = unsafe { &*desc.can_vtable };
                    let inst = unsafe { (vt.create)(spec.as_ptr(), spec.len()) };
                    let node =
                        unsafe { CAbiCanNode::from_raw(name.clone(), inst, vt, Some(keep_alive))? };
                    Ok(LoadedNativePlugin::Can {
                        name,
                        node: Box::new(node),
                    })
                }
                PULSE_PLUGIN_KIND_PIN32 => {
                    if desc.pin32_vtable.is_null() {
                        return Err(format!("Pin32 插件 {name} 缺少 pin32_vtable"));
                    }
                    let vt = unsafe { &*desc.pin32_vtable };
                    let inst = unsafe { (vt.create)(spec.as_ptr(), spec.len()) };
                    let device = unsafe {
                        CAbiPinDevice32::from_raw(name.clone(), inst, vt, Some(keep_alive))?
                    };
                    Ok(LoadedNativePlugin::Pin32 {
                        name,
                        device: Box::new(device),
                    })
                }
                other => Err(format!("未知 ABI v2 外设插件类型 plugin_kind={other}")),
            };
        }

        let entry_ptr = lib.symbol(PULSE_PLUGIN_ENTRY_SYMBOL)?;
        // SAFETY: 符号签名由 C-ABI v1 契约保证。
        let entry: PulsePluginEntryFn = unsafe { std::mem::transmute(entry_ptr) };
        let desc_ptr = unsafe { entry() };
        if desc_ptr.is_null() {
            return Err(format!(
                "插件入口 pulse_peripheral_plugin_v1 返回空描述符 ({})",
                path.display()
            ));
        }
        // SAFETY: desc_ptr 在动态库生命周期内为静态只读描述符。
        let desc: &PulsePluginDescriptor = unsafe { &*desc_ptr };
        if desc.abi_version != PULSE_PLUGIN_ABI_VERSION {
            return Err(format!(
                "外设插件 ABI 版本不兼容: 插件={} 核心={}",
                desc.abi_version, PULSE_PLUGIN_ABI_VERSION
            ));
        }
        let name = if !desc.name_ptr.is_null() && desc.name_len > 0 {
            let bytes = unsafe { std::slice::from_raw_parts(desc.name_ptr, desc.name_len) };
            String::from_utf8_lossy(bytes).into_owned()
        } else {
            path.file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("native-plugin")
                .to_string()
        };

        match desc.plugin_kind {
            PULSE_PLUGIN_KIND_BUS => {
                if desc.bus_vtable.is_null() {
                    return Err(format!("总线插件 {name} 缺少 bus_vtable"));
                }
                let vtable = unsafe { &*desc.bus_vtable };
                let inst = unsafe { (vtable.create)(spec.as_ptr(), spec.len()) };
                let dev = unsafe {
                    CAbiBusPeripheral::from_raw(name.clone(), inst, vtable, Some(keep_alive))?
                };
                Ok(LoadedNativePlugin::Bus {
                    name,
                    device: Box::new(dev),
                })
            }
            PULSE_PLUGIN_KIND_I2C => {
                if desc.i2c_vtable.is_null() {
                    return Err(format!("I2C 插件 {name} 缺少 i2c_vtable"));
                }
                let vtable = unsafe { &*desc.i2c_vtable };
                let inst = unsafe { (vtable.create)(spec.as_ptr(), spec.len()) };
                let slave = unsafe {
                    CAbiI2cSlave::from_raw(name.clone(), inst, vtable, Some(keep_alive))?
                };
                Ok(LoadedNativePlugin::I2c {
                    name,
                    slave: Box::new(slave),
                })
            }
            other => Err(format!("未知外设插件类型 plugin_kind={other}")),
        }
    }
}

/// 从动态库路径加载并实例化 C-ABI v1 外设插件（无需重新编译仿真核心）。
pub fn load_native_plugin_from_path(path: &Path, spec: &str) -> Result<LoadedNativePlugin, String> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        native::load_native_plugin_from_path(path, spec)
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (path, spec);
        Err(
            "native dynamic libraries are unsupported on wasm32; use declarative or JS plugins"
                .into(),
        )
    }
}
