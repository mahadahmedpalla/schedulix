import {
    getToolsForRole,
    type AgentRuntimeContext,
    type AgentToolDefinition,
    type AgentToolParameterProperty,
} from "./agentTools.ts";

export type ModelProvider = "gemini" | "openrouter";

export interface AgentModelOption {
    id: string;
    name: string;
    provider: ModelProvider;
    group: "GOOGLE GEMINI" | "OPENROUTER (FREE)";
    tagline: string;
}

export const AGENT_MODELS: AgentModelOption[] = [
    // GOOGLE GEMINI
    {
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        provider: "gemini",
        group: "GOOGLE GEMINI",
        tagline: "Latest Flash model with fast reasoning and reliable tool calling.",
    },
    {
        id: "gemini-3.7-flash",
        name: "Gemini 3.7 Flash",
        provider: "gemini",
        group: "GOOGLE GEMINI",
        tagline: "High-speed multimodal reasoning for complex multi-step tasks.",
    },
    {
        id: "gemini-3.6-flash",
        name: "Gemini 3.6 Flash",
        provider: "gemini",
        group: "GOOGLE GEMINI",
        tagline: "Balanced speed and accuracy for daily scheduling workflows.",
    },
    {
        id: "gemini-3.5-flash",
        name: "Gemini 3.5 Flash",
        provider: "gemini",
        group: "GOOGLE GEMINI",
        tagline: "Dependable all-round Flash model with strong function calling.",
    },
    {
        id: "gemini-3.5-flash-lite",
        name: "Gemini 3.5 Flash Lite",
        provider: "gemini",
        group: "GOOGLE GEMINI",
        tagline: "Lightweight and fast, ideal for quick calendar queries.",
    },
    {
        id: "gemini-3.1-flash-lite",
        name: "Gemini 3.1 Flash Lite",
        provider: "gemini",
        group: "GOOGLE GEMINI",
        tagline: "Very fast, lightweight, best for quick, simple tasks.",
    },
    // OPENROUTER (FREE)
    {
        id: "nvidia/nemotron-3-ultra-550b-a55b:free",
        name: "Nemotron 3 Ultra 550B",
        provider: "openrouter",
        group: "OPENROUTER (FREE)",
        tagline: "Free flagship 550B reasoning model on OpenRouter.",
    },
    {
        id: "nvidia/nemotron-3.5-super-vl:free",
        name: "Nemotron 3.5 Super VL",
        provider: "openrouter",
        group: "OPENROUTER (FREE)",
        tagline: "Free NVIDIA Nemotron 3.5 Super model on OpenRouter.",
    },
];

export const DEFAULT_MODEL_ID = "gemini-3.1-flash-lite";

export interface AgentActionStep {
    id: string;
    toolName: string;
    label: string;
    category: "read" | "personal_write" | "admin_write";
    args: Record<string, any>;
    status: "running" | "success" | "error";
    summary?: string;
    durationMs?: number;
}

export interface PendingConfirmation {
    id: string;
    toolName: string;
    label: string;
    riskLevel: "destructive" | "bulk";
    headline: string;
    details: string[];
    args: Record<string, any>;
}

export interface ChatMessage {
    id: string;
    role: "user" | "assistant";
    content: string;
    timestamp: number;
    actions?: AgentActionStep[];
    error?: boolean;
}

export interface ConversationThread {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    messages: ChatMessage[];
}

export interface AgentRunResult {
    reply: string;
    actions: AgentActionStep[];
    mutated: boolean;
}

const MAX_AGENT_ITERATIONS = 8;

function getTodayIso(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function buildSystemInstruction(ctx: AgentRuntimeContext, tools: AgentToolDefinition[]): string {
    const today = getTodayIso();
    const weekday = new Date().toLocaleDateString("en-US", { weekday: "long" });
    const isPrivileged = ctx.role === "admin" || ctx.role === "super_admin";

    const roleSummary =
        ctx.role === "super_admin"
            ? "Super Admin (full access to personal calendar + global batch events, subjects, and CR requests across batches)"
            : ctx.role === "admin"
            ? `Sub-Admin / Class Representative (CR) for cohort ${ctx.batchCode || "assigned batch"} — can manage both personal events AND global cohort events, subjects, bulk rescheduling, and student course-link requests`
            : `Student in cohort ${ctx.batchCode || "unassigned"} — can inspect full academic & personal calendar, analyze workload/free days, and create/update/delete personal events or mark academic events complete`;

    return `You are **Schedulix AI**, an autonomous, tool-using academic scheduling agent embedded directly inside Schedulix.

CURRENT SESSION CONTEXT:
- Today's Date: ${today} (${weekday})
- User: ${ctx.userEmail}
- Role & Permissions: ${roleSummary}
- Available Tools (${tools.length}): ${tools.map((t) => t.name).join(", ")}

CORE AGENTIC PRINCIPLES:
1. **Never guess or hallucinate calendar data.** Always use your live tools (\`query_calendar_events\`, \`analyze_schedule\`, \`get_user_context\`, \`list_cr_requests\`, etc.) to inspect real database state before answering questions about events, deadlines, subjects, free days, or requests.
2. **Use full conversation context for follow-ups.** Pay close attention to earlier user messages, your prior replies, and prior actions in this conversation so follow-up references like "move that one", "do the same for OS", or "what about next week?" work naturally.
3. **Reason and chain tools autonomously.** If a user asks something multi-step (e.g., "Find my free days next week and schedule 2 DBMS revision sessions" or "Shift all OS quizzes next week by 2 days"), call read/analysis tools first, verify exact dates/IDs, and then execute the write tools.
4. **Respect role boundaries strictly.**
   - Students can ONLY modify personal events (\`create_personal_event\`, \`update_personal_event\`, \`delete_personal_event\`) and completion status (\`toggle_event_completion\`).
   - ${isPrivileged ? "This user IS a CR/Admin: when they ask to schedule a class quiz/exam/assignment/announcement for the batch, use global event tools (`create_global_event`, `bulk_create_global_events`, `update_global_event`, `delete_global_event`, `reschedule_events_by_offset`). Only use personal event tools if they explicitly say 'personal' or 'for myself'." : "If a student asks to create/edit/delete a global class event or approve CR requests, politely explain that only a CR/Admin can do that, and offer to add it as a personal reminder instead."}
5. **Resolve relative dates accurately.** Today is ${today} (${weekday}). Convert phrases like "tomorrow", "next Friday", "this week", "end of the month" into exact \`YYYY-MM-DD\` dates before calling tools.
6. **Be concise, structured, and helpful.** Use clean markdown (bullet points, bold dates/titles) when summarizing schedules or confirming completed actions. Never dump raw JSON or internal UUIDs unless asked.`;
}

function formatMessageForMemory(msg: ChatMessage): string {
    if (msg.role === "assistant" && msg.actions && msg.actions.length > 0) {
        const actionSummary = msg.actions
            .map((a) => `- ${a.toolName}(${JSON.stringify(a.args)}) => ${a.summary || a.status}`)
            .join("\n");
        return `[Previous tool actions executed:\n${actionSummary}]\n\n${msg.content}`;
    }
    return msg.content;
}

function convertPropToGeminiRestSchema(prop: AgentToolParameterProperty): any {
    const typeMap: Record<string, string> = {
        string: "STRING",
        number: "NUMBER",
        boolean: "BOOLEAN",
        array: "ARRAY",
        object: "OBJECT",
    };

    const schema: any = {
        type: typeMap[prop.type] || "STRING",
        description: prop.description,
    };

    if (prop.enum) {
        schema.enum = prop.enum;
    }

    if (prop.type === "array" && prop.items) {
        if (prop.items.type === "object" && prop.items.properties) {
            const itemProps: Record<string, any> = {};
            for (const [k, v] of Object.entries(prop.items.properties)) {
                itemProps[k] = convertPropToGeminiRestSchema(v);
            }
            schema.items = {
                type: "OBJECT",
                properties: itemProps,
                ...(prop.items.required ? { required: prop.items.required } : {}),
            };
        } else {
            schema.items = { type: typeMap[prop.items.type] || "STRING" };
        }
    }

    return schema;
}

function toGeminiRestFunctionDeclarations(tools: AgentToolDefinition[]) {
    return tools.map((t) => {
        const props: Record<string, any> = {};
        for (const [key, val] of Object.entries(t.parameters.properties)) {
            props[key] = convertPropToGeminiRestSchema(val);
        }
        return {
            name: t.name,
            description: t.description,
            parameters: {
                type: "OBJECT",
                properties: props,
                ...(t.parameters.required && t.parameters.required.length > 0
                    ? { required: t.parameters.required }
                    : {}),
            },
        };
    });
}

function toOpenRouterTools(tools: AgentToolDefinition[]) {
    return tools.map((t) => ({
        type: "function" as const,
        function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
        },
    }));
}

function buildConfirmationPreview(
    tool: AgentToolDefinition,
    args: Record<string, any>
): Omit<PendingConfirmation, "id"> {
    const riskLevel = tool.riskLevel || "bulk";

    if (tool.name === "delete_global_event") {
        return {
            toolName: tool.name,
            label: tool.label,
            riskLevel: "destructive",
            headline: "Permanently delete a class-wide event?",
            details: [
                `Event ID: ${args.event_id || "unknown"}`,
                "This removes the event for every student in the cohort.",
            ],
            args,
        };
    }

    if (tool.name === "reschedule_events_by_offset") {
        const offset = Number(args.days_offset || 0);
        const dir = offset > 0 ? `+${offset} day(s) later` : `${offset} day(s) earlier`;
        const details = [
            `Date window: ${args.start_date} → ${args.end_date}`,
            `Shift amount: ${dir}`,
        ];
        if (args.subject) details.push(`Subject filter: ${args.subject}`);
        if (args.event_type) details.push(`Event type filter: ${args.event_type}`);
        return {
            toolName: tool.name,
            label: tool.label,
            riskLevel: "bulk",
            headline: "Bulk-reschedule global cohort events?",
            details,
            args,
        };
    }

    if (tool.name === "bulk_create_global_events") {
        const list = Array.isArray(args.events) ? args.events : [];
        const previewItems = list
            .slice(0, 5)
            .map((e: any) => `${e.date} · ${e.subject}: ${e.title}`);
        if (list.length > 5) {
            previewItems.push(`...and ${list.length - 5} more event(s)`);
        }
        return {
            toolName: tool.name,
            label: tool.label,
            riskLevel: "bulk",
            headline: `Publish ${list.length} global event${list.length === 1 ? "" : "s"} to the cohort?`,
            details: previewItems.length > 0 ? previewItems : ["Multiple global events"],
            args,
        };
    }

    return {
        toolName: tool.name,
        label: tool.label,
        riskLevel,
        headline: `Confirm "${tool.label}"?`,
        details: [JSON.stringify(args)],
        args,
    };
}

async function executeToolCall(
    toolMap: Map<string, AgentToolDefinition>,
    name: string,
    args: Record<string, any>,
    ctx: AgentRuntimeContext,
    actions: AgentActionStep[],
    onStepUpdate?: (steps: AgentActionStep[]) => void,
    requestConfirmation?: (pending: PendingConfirmation) => Promise<boolean>
): Promise<{ result: any; mutated: boolean }> {
    const tool = toolMap.get(name);
    const stepId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (!tool) {
        const errStep: AgentActionStep = {
            id: stepId,
            toolName: name,
            label: name,
            category: "read",
            args,
            status: "error",
            summary: `Tool "${name}" is not available for your role`,
        };
        actions.push(errStep);
        onStepUpdate?.([...actions]);
        return {
            result: { ok: false, error: `Tool "${name}" does not exist or is not permitted for this role.` },
            mutated: false,
        };
    }

    const step: AgentActionStep = {
        id: stepId,
        toolName: tool.name,
        label: tool.label,
        category: tool.category,
        args,
        status: "running",
        summary: tool.requiresConfirmation ? "Waiting for your confirmation..." : undefined,
    };
    actions.push(step);
    onStepUpdate?.([...actions]);

    // Human-in-the-loop gate ONLY for risky / destructive / bulk CR tools
    if (tool.requiresConfirmation && requestConfirmation) {
        const preview = buildConfirmationPreview(tool, args || {});
        const approved = await requestConfirmation({
            id: stepId,
            ...preview,
        });

        if (!approved) {
            step.status = "error";
            step.summary = "Cancelled by user";
            onStepUpdate?.([...actions]);
            return {
                result: {
                    ok: false,
                    cancelled_by_user: true,
                    summary: "User cancelled this action. Do not retry unless asked.",
                },
                mutated: false,
            };
        }
        step.summary = "Confirmed — executing...";
        onStepUpdate?.([...actions]);
    }

    const startedAt = performance.now();
    try {
        const res = await tool.execute(args || {}, ctx);
        step.status = res.ok ? "success" : "error";
        step.summary = res.summary;
        step.durationMs = Math.round(performance.now() - startedAt);
        onStepUpdate?.([...actions]);
        return { result: res, mutated: Boolean(res.mutated) };
    } catch (err: any) {
        step.status = "error";
        step.summary = err?.message || "Unexpected tool error";
        step.durationMs = Math.round(performance.now() - startedAt);
        onStepUpdate?.([...actions]);
        return {
            result: { ok: false, error: err?.message || "Unexpected tool execution failure" },
            mutated: false,
        };
    }
}

/**
 * Supports BOTH:
 * - Google AI Studio / Gemini Developer API keys (`AQ.` or `AIza`) -> generativelanguage.googleapis.com
 * - Vertex AI Express Mode API keys (`AQ.`) -> aiplatform.googleapis.com (automatic fallback)
 */
async function callGeminiGenerateContent(
    apiKey: string,
    modelId: string,
    payload: Record<string, any>
): Promise<any> {
    const isAqKey = apiKey.startsWith("AQ.");

    const candidateUrls = isAqKey
        ? [
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`,
              `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(modelId)}:generateContent`,
              `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/${encodeURIComponent(modelId)}:generateContent`,
          ]
        : [
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`,
          ];

    let lastError = "";

    for (let i = 0; i < candidateUrls.length; i++) {
        const url = candidateUrls[i];
        const res = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey,
            },
            body: JSON.stringify(payload),
        });

        if (res.ok) {
            return await res.json();
        }

        const errText = await res.text();
        lastError = `Gemini API Error (${res.status}): ${errText.slice(0, 300)}`;

        // If AI Studio rejected an AQ. key (401/403/404), fall back to Vertex Express endpoints
        if (res.status !== 401 && res.status !== 403 && res.status !== 404) {
            break;
        }
    }

    throw new Error(lastError || "Gemini API request failed.");
}

async function runGeminiAgentLoop(
    modelId: string,
    userMessage: string,
    history: ChatMessage[],
    ctx: AgentRuntimeContext,
    tools: AgentToolDefinition[],
    onStepUpdate?: (steps: AgentActionStep[]) => void,
    requestConfirmation?: (pending: PendingConfirmation) => Promise<boolean>
): Promise<AgentRunResult> {
    const apiKey = localStorage.getItem("gemini_api_key")?.trim();
    if (!apiKey) {
        throw new Error("No Gemini API key found. Open Settings in the AI sidebar to add your key (AQ... or AIza...).");
    }

    const systemInstruction = {
        parts: [{ text: buildSystemInstruction(ctx, tools) }],
    };

    const functionDeclarations = toGeminiRestFunctionDeclarations(tools);
    const toolMap = new Map(tools.map((t) => [t.name, t]));
    const actions: AgentActionStep[] = [];
    let mutated = false;

    // Build full multi-turn contents including prior conversation memory
    const contents: any[] = history
        .filter((m) => !m.error && m.content.trim().length > 0)
        .slice(-24)
        .map((m) => ({
            role: m.role === "user" ? "user" : "model",
            parts: [{ text: formatMessageForMemory(m) }],
        }));

    contents.push({
        role: "user",
        parts: [{ text: userMessage }],
    });

    let finalReply = "";

    for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
        const data = await callGeminiGenerateContent(apiKey, modelId, {
            systemInstruction,
            contents,
            tools: [{ functionDeclarations }],
            generationConfig: {
                temperature: 0.2,
            },
        });

        const candidate = data.candidates?.[0];
        const modelContent = candidate?.content;
        const parts: any[] = modelContent?.parts || [];

        if (parts.length === 0) {
            throw new Error("Empty response from Gemini model.");
        }

        // Preserve exact model parts (including thought signatures if present)
        contents.push({
            role: "model",
            parts,
        });

        const functionCallParts = parts.filter((p) => p.functionCall);
        if (functionCallParts.length === 0) {
            finalReply = parts
                .filter((p) => typeof p.text === "string")
                .map((p) => p.text)
                .join("\n")
                .trim();
            break;
        }

        const responseParts: any[] = [];
        for (const p of functionCallParts) {
            const call = p.functionCall;
            const { result, mutated: didMutate } = await executeToolCall(
                toolMap,
                call.name,
                (call.args || {}) as Record<string, any>,
                ctx,
                actions,
                onStepUpdate,
                requestConfirmation
            );
            if (didMutate) mutated = true;

            responseParts.push({
                functionResponse: {
                    name: call.name,
                    response: result,
                },
            });
        }

        contents.push({
            role: "user",
            parts: responseParts,
        });
    }

    if (!finalReply) {
        finalReply = "Done! Let me know if you need anything else.";
    }

    return { reply: finalReply, actions, mutated };
}

async function runOpenRouterAgentLoop(
    modelId: string,
    userMessage: string,
    history: ChatMessage[],
    ctx: AgentRuntimeContext,
    tools: AgentToolDefinition[],
    onStepUpdate?: (steps: AgentActionStep[]) => void,
    requestConfirmation?: (pending: PendingConfirmation) => Promise<boolean>
): Promise<AgentRunResult> {
    const apiKey = localStorage.getItem("openrouter_api_key")?.trim();
    if (!apiKey) {
        throw new Error("No OpenRouter API key found. Open Settings in the AI sidebar to add your key.");
    }

    const toolMap = new Map(tools.map((t) => [t.name, t]));
    const openRouterTools = toOpenRouterTools(tools);
    const actions: AgentActionStep[] = [];
    let mutated = false;

    const messages: any[] = [
        { role: "system", content: buildSystemInstruction(ctx, tools) },
        ...history
            .filter((m) => !m.error && m.content.trim().length > 0)
            .slice(-24)
            .map((m) => ({
                role: m.role,
                content: formatMessageForMemory(m),
            })),
        { role: "user", content: userMessage },
    ];

    let finalReply = "";

    for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
        const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                "HTTP-Referer": window.location.origin,
                "X-Title": "Schedulix AI Agent",
            },
            body: JSON.stringify({
                model: modelId,
                messages,
                tools: openRouterTools,
                tool_choice: "auto",
                temperature: 0.2,
                max_tokens: 1800,
            }),
        });

        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`OpenRouter API Error (${res.status}): ${errText.slice(0, 260)}`);
        }

        const data = await res.json();
        const choice = data.choices?.[0];
        const msg = choice?.message;

        if (!msg) {
            throw new Error("Empty response from OpenRouter.");
        }

        messages.push(msg);

        const toolCalls = msg.tool_calls;
        if (!toolCalls || toolCalls.length === 0) {
            finalReply = msg.content || "Done! Let me know if you need anything else.";
            break;
        }

        for (const tc of toolCalls) {
            let parsedArgs: Record<string, any> = {};
            try {
                parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
            } catch {
                parsedArgs = {};
            }

            const { result, mutated: didMutate } = await executeToolCall(
                toolMap,
                tc.function?.name,
                parsedArgs,
                ctx,
                actions,
                onStepUpdate,
                requestConfirmation
            );
            if (didMutate) mutated = true;

            messages.push({
                role: "tool",
                tool_call_id: tc.id,
                name: tc.function?.name,
                content: JSON.stringify(result),
            });
        }
    }

    if (!finalReply) {
        finalReply = "I completed the requested actions. Let me know if you'd like me to check or adjust anything else.";
    }

    return { reply: finalReply, actions, mutated };
}

export async function runSchedulixAgent(params: {
    model: AgentModelOption;
    userMessage: string;
    history: ChatMessage[];
    ctx: AgentRuntimeContext;
    onStepUpdate?: (steps: AgentActionStep[]) => void;
    requestConfirmation?: (pending: PendingConfirmation) => Promise<boolean>;
}): Promise<AgentRunResult> {
    const tools = getToolsForRole(params.ctx.role);
    const result =
        params.model.provider === "gemini"
            ? await runGeminiAgentLoop(
                  params.model.id,
                  params.userMessage,
                  params.history,
                  params.ctx,
                  tools,
                  params.onStepUpdate,
                  params.requestConfirmation
              )
            : await runOpenRouterAgentLoop(
                  params.model.id,
                  params.userMessage,
                  params.history,
                  params.ctx,
                  tools,
                  params.onStepUpdate,
                  params.requestConfirmation
              );

    if (result.mutated) {
        window.dispatchEvent(new CustomEvent("schedulix:data-changed"));
    }

    return result;
}
