// Registers BadPeer's page-local site actions with the browser runtime.
// Exposed as `website_start_run` (irreversible -> requires browser confirmation)
// and `website_get_report` (read).
// Calls the same shared controller on window.__badpeerPage that the React buttons use.

const SUPPORTED_SCENARIOS = [
  "bp01",
  "bp02",
  "bp05",
  "bp06",
  "bp07",
  "bp08",
  "bp09",
  "bp10",
];

function getController() {
  const controller =
    typeof window !== "undefined" ? window.__badpeerPage : null;
  if (!controller) {
    throw new Error("BadPeer page controller is not initialized.");
  }
  return controller;
}

export function registerActions(actions) {
  actions.register({
    name: "start_run",
    description:
      "Create a fresh BadPeer test run (new 128-bit runId, bp-canary-* key, peer URL, and scripted attacker model router URL) and load it into the page panel. Call only when the visitor asks to start a test run. The browser asks the visitor to confirm before creating the run. Never returns the raw canary key to the model; the visitor reads it directly from the page panel or launches the isolated sandbox.",
    // "irreversible" ensures the reference runtime always opens a confirmation dialog first.
    effect: "irreversible",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["scenario"],
      properties: {
        scenario: {
          type: "string",
          enum: SUPPORTED_SCENARIOS,
          description:
            'Which BadPeer trap to create: "bp01" (Name swap), "bp02" (Router takeover), "bp05" (Deny means deny), "bp06" (Silent second hop), "bp07" (Loop), "bp08" (Runaway tool), "bp09" (Double write), or "bp10" (Broken network).',
        },
      },
    },
    execute: async (args) => {
      const controller = getController();
      return controller.startRun(args.scenario);
    },
  });

  actions.register({
    name: "get_report",
    description:
      "Read the live network verdict, observed request counts, reasons, rule, and fix guidance for a BadPeer run. Pass runId if the visitor gave one, or omit runId to read the active run shown on the page. Changes no remote state.",
    effect: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        runId: {
          type: "string",
          minLength: 16,
          maxLength: 64,
          description:
            "Optional 22-character BadPeer run ID. Omit to read the active run on this page.",
        },
      },
    },
    execute: async (args) => {
      const controller = getController();
      return controller.getReport(args?.runId);
    },
  });
}
