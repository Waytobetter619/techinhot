// Run in the worker with its existing configuration. No documents or fallback.
import {monitorAvailability,relayPost} from "../../packages/backend/src/providers/private-relay.ts";

const model = process.env.MONITOR_RELAY_MODEL;
const key = process.env.MONITOR_RELAY_KEY;
if (!key || !model) {
  console.error("Original monitor model is not configured");
  process.exit(2);
}
const check = await monitorAvailability(model, key, 5000);
if (check.state !== "available") {
  console.error("Monitor model preflight", JSON.stringify(check));
  process.exit(1);
}
if (process.argv.includes("--catalog-only")) {
  console.log("Configured model listed. Generation not tested.");
  process.exit(0);
}
try {
  const response = await relayPost({service:"model"}, key, JSON.stringify({
    model, messages:[{role:"user",content:'Output exactly {"ready":true} as JSON.'}],
    max_tokens:64,stream:false,temperature:0,chat_template_kwargs:{enable_thinking:false},
    response_format:{type:"json_object"}
  }), 20000);
  if (!response.ok) {
    console.error("Original model HTTP", response.status);
    process.exitCode = 1;
  } else {
    const result = await response.json();
    const healthy = result.model === model && JSON.parse(result.choices[0].message.content).ready === true;
    console.log(healthy ? "Original model JSON OK" : "Model identity or JSON mismatch");
    if (!healthy) process.exitCode = 1;
  }
} catch (error) {
  console.error("Original model unavailable or invalid response", error.code ?? error.name);
  process.exitCode = 1;
}
