use super::*;
use tower::ServiceExt;
fn app() -> App {
    App {
        push: None,
        db: PgPoolOptions::new()
            .connect_lazy("postgresql://fixture@127.0.0.1:1/unused")
            .unwrap(),
        origin: "http://127.0.0.1:3000".into(),
        secure: false,
        secret: Arc::new(Zeroizing::new(
            "isolated-test-secret-not-for-deployment-1234".into(),
        )),
        config: Config {
            model_url: "http://127.0.0.1:1/v1".into(),
            model_key: Arc::new(Zeroizing::new("fixture-only".into())),
            translations_per_day: 100,
            gradings_per_day: 100,
        },
        client: reqwest::Client::new(),
        translations: Arc::new(Mutex::new(HashMap::new())),
        translation_slots: Arc::new(Semaphore::new(2)),
        grading: Arc::new(Mutex::new(HashMap::new())),
        login_rate: Arc::new(Mutex::new(HashMap::new())),
        password_slots: Arc::new(Semaphore::new(2)),
        fixture: false,
    }
}
#[tokio::test]
async fn rejects_missing_routes_and_unsupported_methods_without_database_access() {
    let router = app().router();
    for (method, path, status) in [
        ("GET", "/api/no-such-route", 404),
        ("GET", "/api/translate", 405),
        ("DELETE", "/api/cards", 405),
        ("PUT", "/api/reviews", 405),
        ("POST", "/api/session", 405),
        ("DELETE", "/api/auth/sign-out", 405),
        ("GET", "/", 404),
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), status, "{method} {path}");
        assert_eq!(response.headers()["cache-control"], "private, no-store");
        assert_eq!(response.headers()["x-content-type-options"], "nosniff");
    }
}
#[tokio::test]
async fn body_limit_precedes_authentication() {
    let response = app()
        .router()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/auth/sign-in/username")
                .body(Body::from(vec![b'x'; 20_000]))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 413);
}
#[tokio::test]
async fn sessions_fail_closed_and_mutations_require_origin() {
    let router = app().router();
    let r = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/session")
                .header("cookie", "better-auth.session_token=unsigned.attacker")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let json: Value =
        serde_json::from_slice(&to_bytes(r.into_body(), 8192).await.unwrap()).unwrap();
    assert_eq!(json, json!({"authenticated":false}));
    for path in [
        "/api/auth/sign-in/username",
        "/api/auth/sign-out",
        "/api/translate",
        "/api/reviews",
        "/api/cards",
    ] {
        let r = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(path)
                    .header("origin", "https://attacker.invalid")
                    .header("x-forwarded-for", "127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status(), 403, "{path}");
    }
}
#[tokio::test]
async fn spoofed_forwarding_headers_cannot_bypass_login_limit() {
    let router = app().router();
    for i in 0..6 {
        let r = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/sign-in/username")
                    .header("origin", "http://127.0.0.1:3000")
                    .header("content-type", "application/json")
                    .header("x-forwarded-for", format!("192.0.2.{i}"))
                    .header("user-agent", format!("fixture-{i}"))
                    .body(Body::from(r#"{"username":"missing-password"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status().as_u16(), if i < 5 { 401 } else { 429 });
    }
}
/// Serves one scripted raw HTTP response per connection and counts requests.
async fn scripted_model(responses: Vec<String>) -> (String, Arc<std::sync::atomic::AtomicUsize>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = calls.clone();
    tokio::spawn(async move {
        for raw in responses {
            let (mut socket, _) = listener.accept().await.unwrap();
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let mut request = Vec::new();
            let mut buffer = [0u8; 8192];
            // Read headers and the declared body before answering.
            loop {
                let n = socket.read(&mut buffer).await.unwrap();
                request.extend_from_slice(&buffer[..n]);
                let text = String::from_utf8_lossy(&request);
                if let Some(end) = text.find("\r\n\r\n") {
                    let length = text[..end]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap())
                        })
                        .unwrap_or(0);
                    if request.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            socket.write_all(raw.as_bytes()).await.unwrap();
            socket.shutdown().await.ok();
        }
    });
    (url, calls)
}
fn http_ok(body: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
}
#[tokio::test]
async fn grading_retries_a_response_body_cut_off_mid_stream() {
    let grade =
        r#"{"verdict":"correct","reason":"Only capitalization differs.","correction":null}"#;
    let body = json!({"type":"message","stop_reason":"end_turn","content":[{"type":"text","text":grade}],"usage":{"input_tokens":1,"output_tokens":1}}).to_string();
    let truncated = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{}",
        body.len(),
        &body[..body.len() / 2]
    );
    let (url, calls) = scripted_model(vec![truncated, http_ok(&body)]).await;
    let mut app = app();
    app.config.model_url = url;
    let content =
        json!({"english":"Coerce","russian":"принуждать","sense":"to compel","context":""});
    let graded = model::grade_answer(&app, &content, "en-ru", "Принуждать")
        .await
        .unwrap();
    assert_eq!(graded["verdict"], "correct");
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
}
#[tokio::test]
async fn grading_stops_after_two_billed_attempts() {
    let (url, calls) = scripted_model(vec![
        http_ok("not json"),
        http_ok("not json"),
        http_ok("not json"),
    ])
    .await;
    let mut app = app();
    app.config.model_url = url;
    let content =
        json!({"english":"Coerce","russian":"принуждать","sense":"to compel","context":""});
    let error = model::grade_answer(&app, &content, "en-ru", "x")
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid_model_response");
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
}
