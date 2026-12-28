//! 可访问性控件树（AXUIElement BFS）。
//!
//! opensky 的 `guard.point()` 口径：**能按控件名定位就不截图、不调模型**。
//! 这里把当前焦点窗口的可访问性树压成「带编号 + 0..1000 网格坐标」的扁平列表。

use std::ffi::c_void;

use crate::computer_use::{UiNode, UiTreeRequest, UiTreeResult, UI_TREE_DEFAULT_MAX_NODES, GRID_MAX};
use super::ffi::{ax_attr, ax_point, ax_size, ax_string, Arena, AXUIElementCreateSystemWide, CFArrayGetCount, CFArrayGetValueAtIndex, CGPoint};
use super::{main_bounds, point_to_grid, require_accessibility};

/// BFS 最多访问多少个元素（防止病态 UI 树把主线程拖死）。
const MAX_VISITED: usize = 4000;
/// BFS 最大深度。
const MAX_DEPTH: u32 = 14;

pub fn ui_tree(req: &UiTreeRequest) -> Result<UiTreeResult, String> {
    require_accessibility()?;
    let max_nodes = req
        .max_nodes
        .unwrap_or(UI_TREE_DEFAULT_MAX_NODES)
        .clamp(1, 256) as usize;
    let bounds = main_bounds();

    let mut arena = Arena::new();
    let mut nodes: Vec<UiNode> = Vec::new();
    let mut truncated = false;
    // ⚠️ 这两个要在 unsafe 块外取值（块内的 let 出块就没了）。
    let mut app_name = String::new();
    let mut window_name = String::new();

    // SAFETY: 所有 AX / CF 调用都在本块内完成，arena 保证对象生命周期覆盖整个遍历。
    unsafe {
        let system = arena.keep(AXUIElementCreateSystemWide());
        let app = ax_attr(system, "AXFocusedApplication", &mut arena);
        let Some(app) = app else {
            return Ok(UiTreeResult {
                app: app_name,
                window: window_name,
                nodes,
                truncated: false,
            });
        };
        app_name = ax_string(app, "AXTitle", &mut arena).unwrap_or_default();
        let window = ax_attr(app, "AXFocusedWindow", &mut arena);
        window_name = window
            .and_then(|w| ax_string(w, "AXTitle", &mut arena))
            .unwrap_or_default();

        let Some(root) = window else {
            return Ok(UiTreeResult {
                app: app_name,
                window: window_name,
                nodes,
                truncated: false,
            });
        };

        let mut queue: Vec<(*mut c_void, u32)> = vec![(root, 0)];
        let mut visited = 0usize;

        while let Some((el, depth)) = queue.pop() {
            visited += 1;
            if visited > MAX_VISITED {
                truncated = true;
                break;
            }
            if depth > MAX_DEPTH {
                continue;
            }

            if let (Some(pos), Some(size)) = (
                ax_point(el, "AXPosition", &mut arena),
                ax_size(el, "AXSize", &mut arena),
            ) {
                if size.width > 0.0 && size.height > 0.0 {
                    let center = CGPoint {
                        x: pos.x + size.width / 2.0,
                        y: pos.y + size.height / 2.0,
                    };
                    let inside = center.x >= bounds.origin.x
                        && center.x <= bounds.origin.x + bounds.size.width
                        && center.y >= bounds.origin.y
                        && center.y <= bounds.origin.y + bounds.size.height;
                    if inside {
                        let role = ax_string(el, "AXRole", &mut arena).unwrap_or_default();
                        let name = ax_string(el, "AXTitle", &mut arena)
                            .or_else(|| ax_string(el, "AXDescription", &mut arena))
                            .or_else(|| ax_string(el, "AXValue", &mut arena))
                            .unwrap_or_default();
                        let (gx, gy) = point_to_grid(center, &bounds);
                        let gw = ((size.width / bounds.size.width) * GRID_MAX)
                            .round()
                            .clamp(1.0, GRID_MAX);
                        let gh = ((size.height / bounds.size.height) * GRID_MAX)
                            .round()
                            .clamp(1.0, GRID_MAX);
                        if nodes.len() >= max_nodes {
                            truncated = true;
                            break;
                        }
                        nodes.push(UiNode {
                            index: nodes.len() as u32 + 1,
                            role,
                            name,
                            x: gx,
                            y: gy,
                            w: gw as u32,
                            h: gh as u32,
                        });
                    }
                }
            }

            if let Some(children) = ax_attr(el, "AXChildren", &mut arena) {
                let n = CFArrayGetCount(children);
                for i in 0..n {
                    let child = CFArrayGetValueAtIndex(children, i);
                    if !child.is_null() {
                        queue.push((child, depth + 1));
                    }
                }
            }
        }
    }

    Ok(UiTreeResult {
        app: app_name,
        window: window_name,
        nodes,
        truncated,
    })
}
