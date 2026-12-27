import { GoogleGenerativeAI, SchemaType, type FunctionDeclaration } from "@google/generative-ai";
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
    tagline: string;
}

export const AGENT_MODELS: AgentModelOption[] = [
    // Google Gemini
    {
        id: "gemini-2.5-flash",
        name: "Gemini 2.5 Flash",
        provider: "gemini",
        tagline: "Fast, smart reasoning with reliable native tool calling.",
    },
    {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        provider: "gemini",
        tagline: "Deepest reasoning for complex multi-step scheduling & planning.",
    },
    {
        id: "gemini-2.5-flash-lite",
        name: "Gemini 2.5 Flash Lite",
        provider: "gemini",
        tagline: "Ultra-fast, lightweight model for quick lookups & simple tasks.",
    },
    {
        id: "gemini-2.0-flash",
        name: "Gemini 2.0 Flash",
        provider: "gemini",
        tagline: "Balanced everyday speed and tool execution.",
    },
    {
        id: "gemini-3.5-flash",
        name: "Gemini 3.5 Flash",
        provider: "gemini",
        tagline: "Next-gen Flash model (requires API access).",
    },
    // OpenRouter
    {
        id: "openai/gpt-4.1-mini",
        name: "GPT-4.1 Mini",
        provider: "openrouter",
        tagline: "Crisp instruction following & fast tool calls via OpenRouter.",
    },
    {
        id: "openai/gpt-4o-mini",
        name: "GPT-4o Mini",
        provider: "openrouter",
        tagline: "Cost-effective, dependable multi-turn assistant.",
    },
    {
        id: "anthropic/claude-3.5-sonnet",
        name: "Claude 3.5 Sonnet",
        provider: "openrouter",
        tagline: "High-precision agentic planning & clear explanations.",
    },
    {
        id: "google/gemini-2.5-flash",
        name: "Gemini 2.5 Flash (OR)",
        provider: "openrouter",
        tagline: "Gemini 2.5 Flash routed through your OpenRouter key.",
    },
    {
        id: "deepseek/deepseek-chat-v3-0324",
        name: "DeepSeek V3",
        provider: "openrouter",
        tagline: "Strong analytical reasoning at very low cost.",
    },
];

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

export interface ChatMessage {
    id: string;
    role: "user" | "assistant";
    content: string;
    timestamp: number;
    actions?: AgentActionStep[];
    error?: boolean;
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
2. **Reason and chain tools autonomously.** If a user asks something multi-step (e.g., "Find my free days next week and schedule 2 DBMS revision sessions" or "Shift all OS quizzes next week by 2 days"), call read/analysis tools first, verify exact dates/IDs, and then execute the write tools.
3. **Respect role boundaries strictly.**
   - Students can ONLY modify personal events (\`create_personal_event\`, \`update_personal_event\`, \`delete_personal_event\`) and completion status (\`toggle_event_completion\`).
   - ${isPrivileged ? "This user IS a CR/Admin: when they ask to schedule a class quiz/exam/assignment/announcement for the batch, use global event tools (`create_global_event`, `bulk_create_global_events`, `update_global_event`, `delete_global_event`, `reschedule_events_by_offset`). Only use personal event tools if they explicitly say 'personal' or 'for myself'." : "If a student asks to create/edit/delete a global class event or approve CR requests, politely explain that only a CR/Admin can do that, and offer to add it as a personal reminder instead."}
4. **Resolve relative dates accurately.** Today is ${today} (${weekday}). Convert phrases like "tomorrow", "next Friday", "this week", "end of the month" into exact \`YYYY-MM-DD\` dates before calling tools.
5. **Be concise, structured, and helpful.** Use clean markdown (bullet points, bold dates/titles) when summarizing schedules or confirming completed actions. Never dump raw JSON or internal UUIDs unless asked.`;
}

function mapParamTypeToGemini(type: string): SchemaType {
    switch (type) {
        case "number":
            return SchemaType.NUMBER;
        case "boolean":
            return SchemaType.BOOLEAN;
        case "array":
            return SchemaType.ARRAY;
        case "object":
            return SchemaType.OBJECT;
        default:
            return SchemaType.STRING;
    }
}

function convertPropToGeminiSchema(prop: AgentToolParameterProperty): any {
    const schema: any = {
        type: mapParamTypeToGemini(prop.type),
        description: prop.description,
    };
    if (prop.enum) {
        schema.enum = prop.enum;
        schema.format = "enum";
    }
    if (prop.type === "array" && prop.items) {
        if (prop.items.type === "object" && prop.items.properties) {
            const itemProps: Record<string, any> = {};
            for (const [k, v] of Object.entries(prop.items.properties)) {
                itemProps[k] = convertPropToGeminiSchema(v);
            }
            schema.items = {
                type: SchemaType.OBJECT,
                properties: itemProps,
                required: prop.items.required,
            };
        } else {
            schema.items = { type: mapParamTypeToGemini(prop.items.type) };
        }
    }
    return schema;
}

function toGeminiFunctionDeclarations(tools: AgentToolDefinition[]): FunctionDeclaration[] {
    return tools.map((t) => {
        const props: Record<string, any> = {};
        for (const [key, val] of Object.entries(t.parameters.properties)) {
            props[key] = convertPropToGeminiSchema(val);
        }
        return {
            name: t.name,
            description: t.description,
            parameters: {
                type: SchemaType.OBJECT,
                properties: props,
                required: t.parameters.required,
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

async function executeToolCall(
    toolMap: Map<string, AgentToolDefinition>,
    name: string,
    args: Record<string, any>,
    ctx: AgentRuntimeContext,
    actions: AgentActionStep[],
    onStepUpdate?: (steps: AgentActionStep[]) => void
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
    };
    actions.push(step);
    onStepUpdate?.([...actions]);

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

async function runGeminiAgentLoop(
    modelId: string,
    userMessage: string,
    history: ChatMessage[],
    ctx: AgentRuntimeContext,
    tools: AgentToolDefinition[],
    onStepUpdate?: (steps: AgentActionStep[]) => void
): Promise<AgentRunResult> {
    const apiKey = localStorage.getItem("gemini_api_key")?.trim();
    if (!apiKey) {
        throw new Error("No Gemini API key found. Click the settings gear icon in the AI sidebar to add your key.");
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
        model: modelId,
        systemInstruction: buildSystemInstruction(ctx, tools),
        tools: [{ functionDeclarations: toGeminiFunctionDeclarations(tools) }],
    });

    // Convert prior clean turns into Gemini history
    const geminiHistory = history
        .filter((m) => !m.error && m.content.trim().length > 0)
        .slice(-12)
        .map((m) => ({
            role: m.role === "user" ? "user" : "model",
            parts: [{ text: m.content }],
        }));

    const chat = model.startChat({ history: geminiHistory });
    const toolMap = new Map(tools.map((t) => [t.name, t]));
    const actions: AgentActionStep[] = [];
    let mutated = false;

    let response = (await chat.sendMessage(userMessage)).response;

    for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
        const functionCalls = response.functionCalls?.();
        if (!functionCalls || functionCalls.length === 0) {
            break;
        }

        const responseParts: any[] = [];
        for (const call of functionCalls) {
            const { result, mutated: didMutate } = await executeToolCall(
                toolMap,
                call.name,
                (call.args || {}) as Record<string, any>,
                ctx,
                actions,
                onStepUpdate
            );
            if (didMutate) mutated = true;
            responseParts.push({
                functionResponse: {
                    name: call.name,
                    response: result,
                },
            });
        }

        response = (await chat.sendMessage(responseParts)).response;
    }

    const reply = response.text?.() || "Done! Let me know if you need anything else.";
    return { reply, actions, mutated };
}

async function runOpenRouterAgentLoop(
    modelId: string,
    userMessage: string,
    history: ChatMessage[],
    ctx: AgentRuntimeContext,
    tools: AgentToolDefinition[],
    onStepUpdate?: (steps: AgentActionStep[]) => void
): Promise<AgentRunResult> {
    const apiKey = localStorage.getItem("openrouter_api_key")?.trim();
    if (!apiKey) {
        throw new Error("No OpenRouter API key found. Click the settings gear icon in the AI sidebar to add your key.");
    }

    const toolMap = new Map(tools.map((t) => [t.name, t]));
    const openRouterTools = toOpenRouterTools(tools);
    const actions: AgentActionStep[] = [];
    let mutated = false;

    const messages: any[] = [
        { role: "system", content: buildSystemInstruction(ctx, tools) },
        ...history
            .filter((m) => !m.error && m.content.trim().length > 0)
            .slice(-12)
            .map((m) => ({
                role: m.role,
                content: m.content,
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
            throw new Error(`OpenRouter API Error (${res.status}): ${errText.slice(0, 240)}`);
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
                onStepUpdate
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
                  params.onStepUpdate
              )
            : await runOpenRouterAgentLoop(
                  params.model.id,
                  params.userMessage,
                  params.history,
                  params.ctx,
                  tools,
                  params.onStepUpdate
              );

    if (result.mutated) {
        window.dispatchEvent(new CustomEvent("schedulix:data-changed"));
    }

    return result;
}
