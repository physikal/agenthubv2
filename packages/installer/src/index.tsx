import React from "react";
import { render } from "ink";
import { App } from "./app.js";
import { runHeadless } from "./headless.js";

const args = process.argv.slice(2);
// `--reset` is surfaced to the engine via AGENTHUB_RESET so both the TUI and
// headless paths read it from one place (resetRequested).
if (args.includes("--reset")) process.env["AGENTHUB_RESET"] = "1";
const headless = args.includes("--non-interactive") || !process.stdout.isTTY;

if (headless) {
  void runHeadless();
} else {
  const { waitUntilExit } = render(<App />);
  // Force termination once Ink unmounts. Without this, a stray open handle
  // (e.g. an undici keep-alive socket from an Infisical API call) keeps the
  // event loop alive after the final screen's exit(), stranding the operator
  // at a dead "Press any key" prompt.
  void waitUntilExit().then(
    () => process.exit(process.exitCode ?? 0),
    () => process.exit(1),
  );
}
