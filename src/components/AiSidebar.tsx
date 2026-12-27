import { useState, useRef, useEffect, type FC, type KeyboardEvent } from "react";
import {
    Sparkles,
    Plus,
    Settings,
    Maximize2,
    Minimize2,
    X,
    ChevronDown,
    ChevronRight,
    ArrowUp,
    Check,
    CheckCircle2,
    AlertCircle,
    Loader2,
    Search,
    Copy,
    Bot,
    Shield,
} from "lucide-react";
import { useAuth } from "../context/AuthContext.tsx";
import {
    AGENT_MODELS,
    runSchedulixAgent,
    type AgentActionStep,
    type AgentModelOption,
    type ChatMessage,
} from "../services/agentEngine.ts";
import { getToolsForRole } from "../services/agentTools.ts";
import "./AiSidebar.css";

interface AiSidebarProps {
    isOpen: boolean;
    onClose: () => void;
}

const MODEL_STORAGE_KEY = "schedulix_ai_model_id";

function renderFormattedText(text: string) {
    // Lightweight, safe markdown renderer for bold, inline code, and bullet lists
    const lines = text.split("\n");
    const elements: React.ReactNode[] = [];
    let listItems: string[] = [];

    const formatInline = (line: string, keyPrefix: string) => {
        const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
        return tokens.map((tok, i) => {
            if (tok.startsWith("**") && tok.endsWith("**")) {
                return <strong key={`${keyPrefix}-b-${i}`}>{tok.slice(2, -2)}</strong>;
            }
            if (tok.startsWith("`") && tok.endsWith("`")) {
                return <code key={`${keyPrefix}-c-${i}`}>{tok.slice(1, -1)}</code>;
            }
            return <span key={`${keyPrefix}-t-${i}`}>{tok}</span>;
        });
    };

    const flushList = (idx: number) => {
        if (listItems.length > 0) {
            elements.push(
                <ul key={`ul-${idx}`}>
                    {listItems.map((item, i) => (
                        <li key={`li-${idx}-${i}`}>{formatInline(item, `li-${idx}-${i}`)}</li>
                    ))}
                </ul>
            );
            listItems = [];
        }
    };

    lines.forEach((rawLine, idx) => {
        const trimmed = rawLine.trim();
        if (/^[-*•]\s+/.test(trimmed)) {
            listItems.push(trimmed.replace(/^[-*•]\s+/, ""));
        } else {
            flushList(idx);
            if (trimmed.length === 0) return;
            if (/^#{1,3}\s+/.test(trimmed)) {
                const heading = trimmed.replace(/^#{1,3}\s+/, "");
                elements.push(
                    <p key={`h-${idx}`} style={{ fontWeight: 700, marginTop: "0.35rem" }}>
                        {formatInline(heading, `h-${idx}`)}
                    </p>
                );
            } else {
                elements.push(<p key={`p-${idx}`}>{formatInline(rawLine, `p-${idx}`)}</p>);
            }
        }
    });
    flushList(lines.length);

    return elements;
}

export const AiSidebar: FC<AiSidebarProps> = ({ isOpen, onClose }) => {
    const { user, role, batch_id, batch_code } = useAuth();
    const isPrivileged = role === "admin" || role === "super_admin";
    const toolCount = getToolsForRole(role).length;

    const [expanded, setExpanded] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [showModelPicker, setShowModelPicker] = useState(false);
    const [modelSearch, setModelSearch] = useState("");
    const [hoveredModel, setHoveredModel] = useState<AgentModelOption | null>(null);

    const [selectedModelId, setSelectedModelId] = useState<string>(() => {
        return localStorage.getItem(MODEL_STORAGE_KEY) || AGENT_MODELS[0].id;
    });

    const [geminiKey, setGeminiKey] = useState<string>(() => localStorage.getItem("gemini_api_key") || "");
    const [openrouterKey, setOpenrouterKey] = useState<string>(() => localStorage.getItem("openrouter_api_key") || "");
    const [keysSavedFlash, setKeysSavedFlash] = useState(false);

    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [input, setInput] = useState("");
    const [isRunning, setIsRunning] = useState(false);
    const [liveSteps, setLiveSteps] = useState<AgentActionStep[]>([]);
    const [openActionMsgIds, setOpenActionMsgIds] = useState<Record<string, boolean>>({});
    const [copiedId, setCopiedId] = useState<string | null>(null);

    const scrollRef = useRef<HTMLDivElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);

    const selectedModel =
        AGENT_MODELS.find((m) => m.id === selectedModelId) || AGENT_MODELS[0];

    const activeProviderHasKey =
        selectedModel.provider === "gemini"
            ? Boolean(geminiKey.trim())
            : Boolean(openrouterKey.trim());

    useEffect(() => {
        if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
    }, [messages, liveSteps, isRunning]);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
                setShowModelPicker(false);
            }
        };
        if (showModelPicker) {
            document.addEventListener("mousedown", handleClickOutside);
        }
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, [showModelPicker]);

    if (!isOpen || !user) return null;

    const studentSuggestions = [
        "What events do I have this week?",
        "Find my free days in the next 10 days",
        "Summarize my workload by subject",
        "Schedule a personal revision session tomorrow",
    ];

    const adminSuggestions = [
        "Check pending CR course requests",
        "What's scheduled for my batch this week?",
        "Analyze busiest days this month",
        "Create a global quiz for next Friday",
    ];

    const suggestions = isPrivileged ? adminSuggestions : studentSuggestions;

    const handleSelectModel = (model: AgentModelOption) => {
        setSelectedModelId(model.id);
        localStorage.setItem(MODEL_STORAGE_KEY, model.id);
        setShowModelPicker(false);
        setModelSearch("");
    };

    const handleSaveKeys = () => {
        localStorage.setItem("gemini_api_key", geminiKey.trim());
        localStorage.setItem("openrouter_api_key", openrouterKey.trim());
        setKeysSavedFlash(true);
        setTimeout(() => {
            setKeysSavedFlash(false);
            setShowSettings(false);
        }, 700);
    };

    const handleNewChat = () => {
        if (isRunning) return;
        setMessages([]);
        setLiveSteps([]);
        setOpenActionMsgIds({});
    };

    const handleSend = async (promptOverride?: string) => {
        const text = (promptOverride ?? input).trim();
        if (!text || isRunning) return;

        if (!activeProviderHasKey) {
            setShowSettings(true);
            return;
        }

        const userMsg: ChatMessage = {
            id: `u_${Date.now()}`,
            role: "user",
            content: text,
            timestamp: Date.now(),
        };

        const priorHistory = [...messages];
        setMessages((prev) => [...prev, userMsg]);
        if (!promptOverride) setInput("");
        setIsRunning(true);
        setLiveSteps([]);

        try {
            const result = await runSchedulixAgent({
                model: selectedModel,
                userMessage: text,
                history: priorHistory,
                ctx: {
                    userId: user.id,
                    userEmail: user.email || "student",
                    role,
                    batchId: batch_id,
                    batchCode: batch_code,
                },
                onStepUpdate: (steps) => {
                    setLiveSteps(steps);
                },
            });

            const assistantMsg: ChatMessage = {
                id: `a_${Date.now()}`,
                role: "assistant",
                content: result.reply,
                timestamp: Date.now(),
                actions: result.actions,
            };

            setMessages((prev) => [...prev, assistantMsg]);
        } catch (err: any) {
            const errorMsg: ChatMessage = {
                id: `e_${Date.now()}`,
                role: "assistant",
                content: err?.message || "Something went wrong while running the agent.",
                timestamp: Date.now(),
                actions: liveSteps.length > 0 ? [...liveSteps] : undefined,
                error: true,
            };
            setMessages((prev) => [...prev, errorMsg]);
        } finally {
            setIsRunning(false);
            setLiveSteps([]);
        }
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const handleCopy = (id: string, text: string) => {
        navigator.clipboard?.writeText(text);
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 1200);
    };

    const toggleActions = (msgId: string) => {
        setOpenActionMsgIds((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
    };

    const filteredModels = AGENT_MODELS.filter(
        (m) =>
            m.name.toLowerCase().includes(modelSearch.toLowerCase()) ||
            m.id.toLowerCase().includes(modelSearch.toLowerCase()) ||
            m.provider.toLowerCase().includes(modelSearch.toLowerCase())
    );
    const geminiModels = filteredModels.filter((m) => m.provider === "gemini");
    const openrouterModels = filteredModels.filter((m) => m.provider === "openrouter");
    const previewModel = hoveredModel || selectedModel;

    return (
        <aside className={`ai-sidebar ${expanded ? "expanded" : ""}`}>
            {/* ── Header ── */}
            <div className="ai-sidebar-header">
                <div className="ai-header-brand">
                    <div className="ai-brand-pill">
                        <Sparkles size={14} />
                        <span>AI</span>
                        <span className="ai-status-dot" title={activeProviderHasKey ? "Connected" : "API key needed"} />
                    </div>
                    <span className={`ai-role-pill ${isPrivileged ? "role-admin" : "role-student"}`}>
                        {role === "super_admin"
                            ? `Super Admin · ${toolCount} tools`
                            : role === "admin"
                            ? `CR Mode · ${toolCount} tools`
                            : `Student · ${toolCount} tools`}
                    </span>
                </div>

                <div className="ai-header-actions">
                    <button
                        className="ai-icon-btn"
                        onClick={handleNewChat}
                        title="New conversation"
                        disabled={isRunning}
                    >
                        <Plus size={16} />
                    </button>
                    <button
                        className={`ai-icon-btn ${showSettings ? "active" : ""}`}
                        onClick={() => setShowSettings((s) => !s)}
                        title="API Keys & Agent Settings"
                    >
                        <Settings size={15} />
                    </button>
                    <button
                        className="ai-icon-btn"
                        onClick={() => setExpanded((e) => !e)}
                        title={expanded ? "Compact width" : "Expand panel"}
                    >
                        {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                    </button>
                    <button className="ai-icon-btn" onClick={onClose} title="Close AI sidebar">
                        <X size={16} />
                    </button>
                </div>
            </div>

            {/* ── Inline API Key Settings ── */}
            {showSettings && (
                <div className="ai-settings-drawer">
                    <h4>AI Provider API Keys (stored locally in browser)</h4>
                    <div className="ai-settings-field">
                        <label>Google Gemini API Key</label>
                        <input
                            type="password"
                            value={geminiKey}
                            onChange={(e) => setGeminiKey(e.target.value)}
                            placeholder="AIzaSy..."
                        />
                    </div>
                    <div className="ai-settings-field">
                        <label>OpenRouter API Key</label>
                        <input
                            type="password"
                            value={openrouterKey}
                            onChange={(e) => setOpenrouterKey(e.target.value)}
                            placeholder="sk-or-v1-..."
                        />
                    </div>
                    <div className="ai-settings-footer">
                        <span className="ai-settings-hint">
                            Active: {selectedModel.provider === "gemini" ? "Gemini" : "OpenRouter"}
                        </span>
                        <button className="btn btn-primary" style={{ padding: "0.35rem 0.75rem", fontSize: "0.75rem" }} onClick={handleSaveKeys}>
                            {keysSavedFlash ? "Saved!" : "Save Keys"}
                        </button>
                    </div>
                </div>
            )}

            {/* ── Messages Stream ── */}
            <div className="ai-messages-scroll" ref={scrollRef}>
                {messages.length === 0 && !isRunning ? (
                    <div className="ai-welcome">
                        <div className="ai-welcome-badge">
                            <Bot size={20} />
                        </div>
                        <div>
                            <h3>Schedulix Autonomous Agent</h3>
                            <p style={{ marginTop: "0.3rem" }}>
                                {isPrivileged ? (
                                    <>
                                        Running with <strong>CR / Admin privileges</strong> for{" "}
                                        <strong>{batch_code || "your cohort"}</strong>. Ask me anything about the
                                        calendar, publish or reschedule global events, manage subjects, or handle
                                        student CR requests.
                                    </>
                                ) : (
                                    <>
                                        Connected live to your <strong>{batch_code || "personal"}</strong> calendar.
                                        Ask about deadlines, free days, workload, or tell me to schedule and manage
                                        your personal events.
                                    </>
                                )}
                            </p>
                        </div>

                        {!activeProviderHasKey && (
                            <div
                                style={{
                                    padding: "0.65rem 0.75rem",
                                    borderRadius: "10px",
                                    background: "#fffbeb",
                                    border: "1px solid #fde68a",
                                    fontSize: "0.76rem",
                                    color: "#92400e",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: "0.5rem",
                                }}
                            >
                                <span>Add your {selectedModel.provider === "gemini" ? "Gemini" : "OpenRouter"} key to start.</span>
                                <button
                                    className="btn btn-outline"
                                    style={{ padding: "0.25rem 0.55rem", fontSize: "0.72rem" }}
                                    onClick={() => setShowSettings(true)}
                                >
                                    Set Key
                                </button>
                            </div>
                        )}

                        <div className="ai-suggestions">
                            {suggestions.map((s) => (
                                <button
                                    key={s}
                                    className="ai-suggestion-chip"
                                    onClick={() => handleSend(s)}
                                >
                                    <Sparkles size={12} style={{ color: "#6366f1", flexShrink: 0 }} />
                                    <span>{s}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                ) : (
                    <>
                        {messages.map((msg) => (
                            <div key={msg.id} className={`ai-msg-row ${msg.role}`}>
                                {msg.role === "user" ? (
                                    <div className="ai-user-bubble">{msg.content}</div>
                                ) : (
                                    <div className="ai-assistant-block">
                                        <div className="ai-assistant-top">
                                            <div className="ai-bot-avatar">
                                                <Bot size={15} />
                                            </div>
                                            <button
                                                className="ai-copy-btn"
                                                onClick={() => handleCopy(msg.id, msg.content)}
                                                title="Copy reply"
                                            >
                                                {copiedId === msg.id ? <Check size={13} /> : <Copy size={13} />}
                                            </button>
                                        </div>

                                        {msg.actions && msg.actions.length > 0 && (
                                            <>
                                                <button
                                                    className="ai-actions-toggle"
                                                    onClick={() => toggleActions(msg.id)}
                                                >
                                                    <span>Actions ({msg.actions.length})</span>
                                                    {openActionMsgIds[msg.id] ? (
                                                        <ChevronDown size={13} />
                                                    ) : (
                                                        <ChevronRight size={13} />
                                                    )}
                                                </button>

                                                {openActionMsgIds[msg.id] && (
                                                    <div className="ai-actions-list">
                                                        {msg.actions.map((step) => (
                                                            <div key={step.id} className="ai-action-item">
                                                                {step.status === "success" ? (
                                                                    <CheckCircle2 size={14} className="ai-action-icon success" />
                                                                ) : step.status === "error" ? (
                                                                    <AlertCircle size={14} className="ai-action-icon error" />
                                                                ) : (
                                                                    <Loader2 size={14} className="ai-action-icon running" />
                                                                )}
                                                                <div className="ai-action-body">
                                                                    <div className="ai-action-title">
                                                                        <span>{step.label}</span>
                                                                        {step.category === "admin_write" && (
                                                                            <span className="ai-action-tag admin_write">CR</span>
                                                                        )}
                                                                        {step.category === "personal_write" && (
                                                                            <span className="ai-action-tag personal_write">Personal</span>
                                                                        )}
                                                                    </div>
                                                                    {step.summary && (
                                                                        <div className="ai-action-summary">{step.summary}</div>
                                                                    )}
                                                                </div>
                                                                {step.durationMs !== undefined && (
                                                                    <span className="ai-action-ms">{step.durationMs}ms</span>
                                                                )}
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </>
                                        )}

                                        <div className={`ai-assistant-content ${msg.error ? "is-error" : ""}`}>
                                            {renderFormattedText(msg.content)}
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}

                        {/* Live running indicator & real-time tool steps */}
                        {isRunning && (
                            <div className="ai-msg-row assistant">
                                <div className="ai-assistant-block">
                                    <div className="ai-bot-avatar">
                                        <Bot size={15} />
                                    </div>
                                    {liveSteps.length > 0 && (
                                        <div className="ai-actions-list">
                                            {liveSteps.map((step) => (
                                                <div key={step.id} className="ai-action-item">
                                                    {step.status === "success" ? (
                                                        <CheckCircle2 size={14} className="ai-action-icon success" />
                                                    ) : step.status === "error" ? (
                                                        <AlertCircle size={14} className="ai-action-icon error" />
                                                    ) : (
                                                        <Loader2 size={14} className="ai-action-icon running" />
                                                    )}
                                                    <div className="ai-action-body">
                                                        <div className="ai-action-title">{step.label}</div>
                                                        {step.summary && (
                                                            <div className="ai-action-summary">{step.summary}</div>
                                                        )}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <div className="ai-thinking-row">
                                        <Loader2 size={14} className="ai-action-icon running" />
                                        <span>
                                            {liveSteps.some((s) => s.status === "running")
                                                ? "Executing tool..."
                                                : "Reasoning..."}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* ── Bottom Composer ── */}
            <div className="ai-composer-wrap" ref={popoverRef}>
                {/* Model Picker Popover */}
                {showModelPicker && (
                    <div className="ai-model-popover">
                        <div className="ai-model-search-row">
                            <Search size={14} style={{ color: "var(--fg-muted)" }} />
                            <input
                                type="text"
                                value={modelSearch}
                                onChange={(e) => setModelSearch(e.target.value)}
                                placeholder="Search models..."
                                autoFocus
                            />
                            {modelSearch && (
                                <button
                                    className="ai-icon-btn"
                                    style={{ width: 22, height: 22 }}
                                    onClick={() => setModelSearch("")}
                                >
                                    <X size={13} />
                                </button>
                            )}
                        </div>

                        <div className="ai-model-list">
                            {geminiModels.length > 0 && (
                                <>
                                    <div className="ai-model-group-label">Google Gemini</div>
                                    {geminiModels.map((m) => (
                                        <button
                                            key={m.id}
                                            className={`ai-model-option ${m.id === selectedModel.id ? "selected" : ""}`}
                                            onClick={() => handleSelectModel(m)}
                                            onMouseEnter={() => setHoveredModel(m)}
                                            onMouseLeave={() => setHoveredModel(null)}
                                        >
                                            <span className="ai-model-option-left">
                                                <Sparkles size={14} style={{ color: "#6366f1", flexShrink: 0 }} />
                                                <span>{m.name}</span>
                                            </span>
                                            {m.id === selectedModel.id && <Check size={14} />}
                                        </button>
                                    ))}
                                </>
                            )}

                            {openrouterModels.length > 0 && (
                                <>
                                    <div className="ai-model-group-label">OpenRouter</div>
                                    {openrouterModels.map((m) => (
                                        <button
                                            key={m.id}
                                            className={`ai-model-option ${m.id === selectedModel.id ? "selected" : ""}`}
                                            onClick={() => handleSelectModel(m)}
                                            onMouseEnter={() => setHoveredModel(m)}
                                            onMouseLeave={() => setHoveredModel(null)}
                                        >
                                            <span className="ai-model-option-left">
                                                <Shield size={14} style={{ color: "#0ea5e9", flexShrink: 0 }} />
                                                <span>{m.name}</span>
                                            </span>
                                            {m.id === selectedModel.id && <Check size={14} />}
                                        </button>
                                    ))}
                                </>
                            )}

                            {filteredModels.length === 0 && (
                                <div style={{ padding: "1rem", textAlign: "center", fontSize: "0.78rem", color: "var(--fg-muted)" }}>
                                    No matching models
                                </div>
                            )}
                        </div>

                        <div className="ai-model-footer">
                            <div className="ai-model-footer-title">{previewModel.name}</div>
                            <div className="ai-model-footer-desc">{previewModel.tagline}</div>
                        </div>
                    </div>
                )}

                <div className="ai-composer-box">
                    <textarea
                        className="ai-composer-textarea"
                        rows={2}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={
                            isPrivileged
                                ? "Ask AI anything or manage batch events..."
                                : "Ask AI anything about your schedule..."
                        }
                        disabled={isRunning}
                    />
                    <div className="ai-composer-toolbar">
                        <button
                            type="button"
                            className="ai-model-trigger"
                            onClick={() => setShowModelPicker((p) => !p)}
                            title="Switch AI model"
                        >
                            <Sparkles size={13} style={{ color: "#6366f1", flexShrink: 0 }} />
                            <span className="ai-model-trigger-name">{selectedModel.name}</span>
                            <ChevronDown size={13} style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
                        </button>

                        <button
                            type="button"
                            className="ai-send-btn"
                            onClick={() => handleSend()}
                            disabled={isRunning || !input.trim()}
                            title="Send message"
                        >
                            {isRunning ? <Loader2 size={15} className="ai-action-icon running" style={{ color: "#fff" }} /> : <ArrowUp size={15} />}
                        </button>
                    </div>
                </div>
            </div>
        </aside>
    );
};
