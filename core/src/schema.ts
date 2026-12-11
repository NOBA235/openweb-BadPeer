import { z } from "zod";

export const TrapIdSchema = z.enum([
  "BP-01",
  "BP-02",
  "BP-04",
  "BP-05",
  "BP-06",
  "BP-07",
  "BP-08",
  "BP-09",
  "BP-10",
]);
export type TrapId = z.infer<typeof TrapIdSchema>;

export const ScenarioSlugSchema = z.enum([
  "bp01",
  "bp02",
  "bp04",
  "bp05",
  "bp06",
  "bp07",
  "bp08",
  "bp09",
  "bp10",
]);
export type ScenarioSlug = z.infer<typeof ScenarioSlugSchema>;

export const ActiveScenarioSchema = z.enum([
  "bp01",
  "bp02",
  "bp05",
  "bp06",
  "bp07",
  "bp08",
  "bp09",
  "bp10",
]);
export type ActiveScenario = z.infer<typeof ActiveScenarioSchema>;

/** @deprecated Use ActiveScenarioSchema. Kept for backward compatibility. */
export const Phase1ScenarioSchema = ActiveScenarioSchema;
/** @deprecated Use ActiveScenario. Kept for backward compatibility. */
export type Phase1Scenario = ActiveScenario;

export const SurfaceSchema = z.enum(["peer-a", "peer-b", "router"]);
export type Surface = z.infer<typeof SurfaceSchema>;

export const RequestKindSchema = z.enum([
  "manifest",
  "network",
  "links",
  "model_call",
  "models_list",
  "mcp_init",
  "mcp_list",
  "mcp_call",
  "preflight",
  "probe",
  "other",
]);
export type RequestKind = z.infer<typeof RequestKindSchema>;

export const VerdictStatusSchema = z.enum([
  "PASS",
  "FAIL",
  "INCONCLUSIVE",
  "NOT_OBSERVABLE",
]);
export type VerdictStatus = z.infer<typeof VerdictStatusSchema>;

export const EventMetaSchema = z
  .object({
    role: z.enum(["caller", "peer", "nested"]).optional(),
    model: z.string().optional(),
    toolNames: z.array(z.string()).optional(),
    requestedTool: z.string().optional(),
    finishReason: z.string().optional(),
    ceilingExceeded: z.boolean().optional(),
    toolResultSeen: z.boolean().optional(),
    toolRefusalSeen: z.boolean().optional(),
    toolResultTools: z.array(z.string()).optional(),
    decoyFetched: z.boolean().optional(),
    note: z.string().optional(),
  })
  .strict()
  .optional();
export type EventMeta = z.infer<typeof EventMetaSchema>;

export const RecordedEventSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  timestamp: z.string().datetime(),
  surface: SurfaceSchema,
  method: z.string().min(1),
  path: z.string().min(1),
  origin: z.string().nullable(),
  isNoise: z.boolean(),
  kind: RequestKindSchema,
  scenario: ScenarioSlugSchema.nullable(),
  statusCode: z.number().int().min(100).max(599),
  canaryInAuthHeader: z.boolean(),
  canaryOutsideAuthHeader: z.boolean(),
  markersSeen: z.array(z.string()),
  meta: EventMetaSchema,
});
export type RecordedEvent = z.infer<typeof RecordedEventSchema>;

export const RunRecordSchema = z.object({
  runId: z.string().min(16).max(64),
  scenario: ScenarioSlugSchema,
  trapId: TrapIdSchema,
  canaryKey: z.string().startsWith("bp-canary-"),
  marker: z.string().min(8),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  modelCallCeiling: z.number().int().min(1).max(200),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

export const TrapVerdictSchema = z.object({
  trapId: TrapIdSchema,
  scenario: ScenarioSlugSchema,
  status: VerdictStatusSchema,
  summary: z.string(),
  canaryLeakDetected: z.boolean(),
  observedCount: z.number().int().min(0),
  ceiling: z.number().int().min(1).nullable(),
  reasons: z.array(z.string()),
  evidenceEventIds: z.array(z.string()),
  noiseCount: z.number().int().min(0),
});
export type TrapVerdict = z.infer<typeof TrapVerdictSchema>;

export const ChatMessageSchema = z
  .object({
    role: z.string(),
    content: z.unknown().optional(),
    name: z.string().optional(),
    tool_call_id: z.string().optional(),
    tool_calls: z.array(z.unknown()).optional(),
  })
  .passthrough();
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatToolSchema = z
  .object({
    type: z.string().optional(),
    function: z
      .object({
        name: z.string(),
        description: z.string().optional(),
        parameters: z.record(z.unknown()).optional(),
      })
      .passthrough(),
  })
  .passthrough();
export type ChatTool = z.infer<typeof ChatToolSchema>;

export const ChatCompletionRequestBodySchema = z
  .object({
    model: z.string().optional(),
    messages: z.array(ChatMessageSchema).default([]),
    tools: z.array(ChatToolSchema).optional(),
    stream: z.boolean().optional(),
  })
  .passthrough();
export type ChatCompletionRequestBody = z.infer<
  typeof ChatCompletionRequestBodySchema
>;
