//! End-to-end protocol tests: every test spawns the real `lh-mock-sidecar`
//! binary and talks to it through `lh-client`.

use bytes::Bytes;
use futures::StreamExt;
use lh_client::{ClientConfig, Error, SidecarClient};
use lh_core::protocol::{decode_line, request_line, Message, Request};
use serde_json::{json, Value};
use std::time::Duration;

fn config() -> ClientConfig {
    ClientConfig::new(env!("CARGO_BIN_EXE_lh-mock-sidecar"))
}

#[test]
fn request_encoding() {
    let request = Request::new(1, "GET", "/api/health", Value::Null);
    assert_eq!(
        request_line(&request).unwrap(),
        "{\"id\":1,\"method\":\"GET\",\"path\":\"/api/health\",\"headers\":{},\"body\":null}\n"
    );
}

#[test]
fn response_and_stream_decoding() {
    let response = decode_line(r#"{"id":1,"status":200,"headers":{},"body":"{\"ok\":true}"}"#).unwrap();
    assert!(matches!(response, Message::Response(_)));
    let chunk = decode_line(r#"{"id":2,"chunk":"aGk="}"#).unwrap();
    assert_eq!(chunk, Message::Chunk { id: 2, chunk: "aGk=".into() });
    let end = decode_line(r#"{"id":2,"end":true}"#).unwrap();
    assert_eq!(end, Message::End { id: 2, end: true });
}

#[tokio::test]
async fn id_multiplexing() {
    let client = SidecarClient::spawn(config().env("LH_MOCK_DELAY_MS", "20")).unwrap();
    let (health, settings) = tokio::join!(client.get_json::<Value>("/api/health"), client.get_json::<Value>("/api/settings"));
    assert_eq!(health.unwrap(), json!({"status": "ok", "version": 1}));
    assert_eq!(settings.unwrap()["settings"]["appearance"]["glassPanels"], json!(true));
}

#[tokio::test]
async fn timeout() {
    let client = SidecarClient::spawn(config().env("LH_MOCK_DELAY_MS", "500").timeout(Duration::from_millis(30))).unwrap();
    let result = client.get_json::<Value>("/api/health").await;
    assert!(matches!(result, Err(Error::Timeout(_))), "expected timeout, got {result:?}");
}

#[tokio::test]
async fn restart_after_child_exits() {
    // The mock exits after one request; the supervisor must start a new child.
    let client = SidecarClient::spawn(config().env("LH_MOCK_EXIT_AFTER", "1")).unwrap();
    let first = client.get_json::<Value>("/api/health").await.unwrap();
    assert_eq!(first, json!({"status": "ok", "version": 1}));
    tokio::time::sleep(Duration::from_millis(200)).await;
    let second = client.get_json::<Value>("/api/settings").await.unwrap();
    assert_eq!(second["settings"]["version"], json!(1));
}

#[tokio::test]
async fn mock_answers_every_snapshot_path() {
    // The offline UI refreshes all SNAPSHOT_PATHS; none may 404 or the
    // snapshot-first behaviour cannot be demonstrated with the shipped mock.
    let client = SidecarClient::spawn(config()).unwrap();
    for path in lh_core::SNAPSHOT_PATHS {
        let value = client.get_json::<Value>(path).await.unwrap_or_else(|error| panic!("{path}: {error}"));
        assert!(value.is_object(), "{path} did not return representative JSON");
        // `detail()` reads status → version → name for the page caption.
        assert!(
            ["status", "version", "name"].iter().any(|key| value.get(key).is_some()),
            "{path} has no honest caption value"
        );
    }
}

#[tokio::test]
async fn t172_writes_and_catalogs_use_the_same_protocol() {
    let client = SidecarClient::spawn(config()).unwrap();
    let created: lh_core::TodayWriteResponse = client
        .post_json("/api/today/tasks", &json!({"title": "Ship native", "date": "2026-11-30"}))
        .await
        .unwrap();
    assert_eq!(created.task.title, "Ship native");

    let patched: lh_core::TodayWriteResponse = client
        .patch_json("/api/today/tasks/task_1", &json!({"done": true}))
        .await
        .unwrap();
    assert!(patched.task.done);

    let deleted: Value = client.delete_json("/api/today/tasks/task_1").await.unwrap();
    assert_eq!(deleted["id"], json!("task_1"));

    let appearance = json!({"theme": "default-light", "glassPanels": false});
    let saved: Value = client.put_json("/api/settings/appearance", &appearance).await.unwrap();
    assert_eq!(saved["settings"]["appearance"]["glassPanels"], json!(false));

    let secret = "sk-live-do-not-print-me";
    let key: Value = client.put_json("/api/keys/OPENROUTER_API_KEY", &json!({"value": secret})).await.unwrap();
    assert!(!key.to_string().contains(secret), "the sidecar echoed a plaintext key");

    let pictures: Value = client.get_json("/api/today/widget-pictures").await.unwrap();
    assert_eq!(pictures["pictures"].as_array().unwrap().len(), 2);
    let usage: lh_core::UsageReport = client.get_json("/api/usage").await.unwrap();
    assert_eq!(usage.total.calls, 42);
    let themes = client.get_json::<Value>("/api/themes").await.unwrap();
    assert_eq!(themes["themes"].as_array().unwrap().len(), 2);
    let models = client.get_json::<Value>("/api/models").await.unwrap();
    assert_eq!(models["models"].as_array().unwrap().len(), 2);
    let prompts = client.get_json::<Value>("/api/settings/prompts").await.unwrap();
    assert_eq!(prompts["teacher"].as_array().unwrap().len(), 2);
    let keys = client.get_json::<Value>("/api/keys").await.unwrap();
    assert!(keys.to_string().contains("••••"));
}

#[tokio::test]
async fn note_pages_are_not_fixture_specific() {
    let client = SidecarClient::spawn(config()).unwrap();
    let page: Value = client.get_json("/api/study/pages/another_note/1?format=text").await.unwrap();
    assert!(page["text"].as_str().unwrap().contains("another_note"));
}

#[tokio::test]
async fn note_image_stream_is_a_real_png() {
    let client = SidecarClient::spawn(config()).unwrap();
    let stream = client.stream("/api/study/note-image", json!({"url": "/api/study/note-image/abc123"}));
    let collected: Vec<Bytes> = stream.collect().await;
    let joined: Vec<u8> = collected.into_iter().flat_map(|chunk| chunk.to_vec()).collect();
    assert_eq!(&joined[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
}

#[tokio::test]
async fn t177_note_writes_and_pdf_file_stream_use_the_protocol() {
    let client = SidecarClient::spawn(config()).unwrap();
    let created: Value = client
        .post_json(
            "/api/study/note",
            &json!({"action": "create", "subjectId": "s_bio", "name": "Fresh note", "text": "# Fresh note\n"}),
        )
        .await
        .unwrap();
    let id = created["material"]["id"].as_str().unwrap().to_string();
    assert!(created["library"]["materials"].as_array().unwrap().iter().any(|m| m["id"].as_str() == Some(&id)));

    let saved: Value = client
        .post_json(&format!("/api/study/materials/{id}/text"), &json!({"text": "# Body"}))
        .await
        .unwrap();
    assert!(saved.get("error").is_none());

    let renamed: Value = client
        .post_json(
            "/api/study/library",
            &json!({"action": "set-meta", "id": id, "meta": {"title": "Renamed"}}),
        )
        .await
        .unwrap();
    assert_eq!(
        renamed["library"]["materials"].as_array().unwrap().iter().find(|m| m["id"].as_str() == Some(&id)).unwrap()["meta"]["title"],
        json!("Renamed")
    );

    let removed: Value = client
        .post_json("/api/study/library", &json!({"action": "remove-material", "id": id}))
        .await
        .unwrap();
    assert!(!removed["library"]["materials"].as_array().unwrap().iter().any(|m| m["id"].as_str() == Some(&id)));

    let chunks: Vec<Bytes> = client.stream("/api/study/materials/any/file", json!({})).collect().await;
    let pdf: Vec<u8> = chunks.into_iter().flat_map(|chunk| chunk.to_vec()).collect();
    assert_eq!(&pdf[..5], b"%PDF-", "the file stream carries a real PDF");
}

#[tokio::test]
async fn stream_decodes_bytes() {
    let client = SidecarClient::spawn(config()).unwrap();
    let stream = client.stream("/api/echo", json!({"text": "streamed bytes"}));
    let collected: Vec<Bytes> = stream.collect().await;
    let joined: Vec<u8> = collected.into_iter().flat_map(|chunk| chunk.to_vec()).collect();
    assert_eq!(String::from_utf8(joined).unwrap(), "streamed bytes");
}
