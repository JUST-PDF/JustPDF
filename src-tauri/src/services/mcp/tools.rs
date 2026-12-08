//! MCP 도구 목록 — 웹뷰 엔진과 같은 카탈로그 파일(src/services/agents/tools.json)을 컴파일 때 넣는다
//!
//!  - `$ref: "#/$defs/…"`를 펼쳐 도구마다 스키마가 혼자 서게 한다 (클라이언트가 $defs를 몰라도 된다)
//!  - 내부 표시 `kind`는 빼고 MCP `annotations`(readOnlyHint 등)로 바꾼다
//!  - 좌표를 받는 도구 설명에는 좌표계 안내를 붙인다

use std::collections::HashSet;
use std::sync::OnceLock;

use serde_json::{Map, Value, json};

const CATALOG: &str = include_str!("../../../../src/services/agents/tools.json");

pub struct ToolCatalog {
    pub tools: Value,
    names: HashSet<String>,
    pub coordinate_note: String,
}

impl ToolCatalog {
    pub fn contains(&self, name: &str) -> bool {
        self.names.contains(name)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.names.len()
    }
}

fn inline_refs(value: &mut Value, defs: &Map<String, Value>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(reference)) = map.get("$ref")
                && let Some(name) = reference.strip_prefix("#/$defs/")
                && let Some(def) = defs.get(name)
            {
                let mut def = def.clone();
                inline_refs(&mut def, defs);
                *value = def;
                return;
            }
            for child in map.values_mut() {
                inline_refs(child, defs);
            }
        }
        Value::Array(items) => {
            for item in items {
                inline_refs(item, defs);
            }
        }
        _ => {}
    }
}

fn uses_coordinates(schema: &Value) -> bool {
    let properties = schema.get("properties").and_then(Value::as_object);
    properties.is_some_and(|p| p.contains_key("rect") || p.contains_key("x") || p.contains_key("targets") || p.contains_key("textOrRects"))
}

fn build() -> ToolCatalog {
    let catalog: Value = serde_json::from_str(CATALOG).expect("tools.json 형식");
    let defs = catalog.get("$defs").and_then(Value::as_object).cloned().unwrap_or_default();
    let note = catalog.get("coordinateNote").and_then(Value::as_str).unwrap_or_default().to_owned();
    let mut names = HashSet::new();
    let mut tools = Vec::new();
    for tool in catalog.get("tools").and_then(Value::as_array).into_iter().flatten() {
        let name = tool.get("name").and_then(Value::as_str).expect("도구 이름").to_owned();
        let read = tool.get("kind").and_then(Value::as_str) == Some("read");
        let mut schema = tool.get("inputSchema").cloned().unwrap_or_else(|| json!({ "type": "object" }));
        inline_refs(&mut schema, &defs);
        let mut description = tool.get("description").and_then(Value::as_str).unwrap_or_default().to_owned();
        if !read && uses_coordinates(&schema) && !note.is_empty() {
            description.push(' ');
            description.push_str(&note);
        }
        let annotations = if read {
            json!({ "readOnlyHint": true, "openWorldHint": false })
        } else {
            json!({
                "readOnlyHint": name == "jump_to_page",
                "destructiveHint": name == "delete_pages",
                "idempotentHint": false,
                "openWorldHint": false
            })
        };
        tools.push(json!({
            "name": name,
            "title": tool.get("title").cloned().unwrap_or(Value::Null),
            "description": description,
            "inputSchema": schema,
            "annotations": annotations,
        }));
        names.insert(name);
    }
    ToolCatalog { tools: Value::Array(tools), names, coordinate_note: note }
}

pub fn catalog() -> &'static ToolCatalog {
    static CATALOG_CELL: OnceLock<ToolCatalog> = OnceLock::new();
    CATALOG_CELL.get_or_init(build)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_lists_read_and_write_tools_without_refs_or_internal_fields() {
        let catalog = catalog();
        assert_eq!(catalog.len(), 15);
        for name in [
            "list_open_documents",
            "get_active_context",
            "read_pages",
            "search_document",
            "get_page_image",
            "get_proposal_status",
            "edit_text",
            "add_text_box",
            "add_highlight",
            "add_sticky_note",
            "rotate_pages",
            "reorder_pages",
            "delete_pages",
            "mark_redaction",
            "jump_to_page",
        ] {
            assert!(catalog.contains(name), "{name}");
        }
        // 저장·영구 마스킹 확정 도구는 없다
        for forbidden in ["save", "save_document", "apply_redactions", "flatten_redactions", "export", "open_file", "read_file"] {
            assert!(!catalog.contains(forbidden), "{forbidden}");
        }
        let text = catalog.tools.to_string();
        assert!(!text.contains("$ref"));
        assert!(!text.contains("\"kind\""));
        let tools = catalog.tools.as_array().unwrap();
        let find = |n: &str| tools.iter().find(|t| t["name"] == n).unwrap();
        assert_eq!(find("read_pages")["annotations"]["readOnlyHint"], true);
        assert_eq!(find("delete_pages")["annotations"]["destructiveHint"], true);
        assert_eq!(find("add_text_box")["inputSchema"]["properties"]["rect"]["required"], json!(["x", "y", "width", "height"]));
        assert!(find("mark_redaction")["description"].as_str().unwrap().contains("top-left"));
        assert!(!find("read_pages")["description"].as_str().unwrap().contains("top-left"));
        for tool in tools {
            assert_eq!(tool["inputSchema"]["type"], "object");
            assert!(tool["description"].as_str().is_some_and(|d| !d.is_empty()));
        }
    }
}
