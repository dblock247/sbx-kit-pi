import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";

const policy = readFileSync(new URL("./APPEND_SYSTEM.md", import.meta.url), "utf8").trim();

export default function mqttPolicy(pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    // Pi may select a trusted project appendix or an explicit CLI appendix
    // instead of the profile file. Keep its text and add the kit policy only
    // if missing, without editing the workspace or making a trust decision.
    const options = event.systemPromptOptions;
    if (!options.appendSystemPrompt.includes(policy)) {
      options.appendSystemPrompt = [options.appendSystemPrompt, policy].filter(Boolean).join("\n\n");
    }
  });
}
