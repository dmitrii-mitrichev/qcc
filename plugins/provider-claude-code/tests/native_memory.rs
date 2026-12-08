//! The agent's own memory read from anonymised fixtures in `fixtures/memory/home`,
//! through the real wasm host, compared with `fixtures/memory/native.json`.

use std::path::PathBuf;

use qcc_plugin_testkit::{
    Bench, Outcome, PluginRequest, ProviderRequest, assert_golden_text, home_folder,
};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures").join(name)
}

#[test]
fn reads_its_memory_into_items() {
    let bench =
        Bench::bundled("provider-claude-code").daemon(home_folder(fixture("memory/home"))).build();
    let request = PluginRequest::Provider {
        provider: "claude-code".into(),
        request: ProviderRequest::ReadNativeMemory,
    };
    let Outcome::NativeMemory(report) = bench.call(request).unwrap() else {
        panic!("not a memory report");
    };
    let text = serde_json::to_string_pretty(&report).unwrap() + "\n";
    assert_golden_text(fixture("memory/native.json"), &text);
}
