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
    ChevronLeft,
    ArrowUp,
    Check,
    CheckCircle2,
    AlertCircle,
    Loader2,
    Search,
    Copy,
    Bot,
    History,
    Trash2,
    Info,
    Cpu,
    ShieldAlert,
    Layers,
} from "lucide-react";
import { useAuth } from "../context/AuthContext.tsx";
import {
    AGENT_MODELS,
    DEFAULT_MODEL_ID,
    runSchedulixAgent,
    type AgentActionStep,
    type AgentModelOption,
    type ChatMessage,
    type ConversationThread,
    type PendingConfirmation,
} from "../services/agentEngine.ts";
import { getToolsForRole } from "../services/agentTools.ts";
import "./AiSidebar.css";

interface AiSidebarProps {
    isOpen: boolean;
    onClose: () => void;
}

type DrawerView = "closed" | "history" | "settings";

const MODEL_STORAGE_KEY = "schedulix_ai_model_id";

function getConvStorageKey(userId: string) {
    return `schedulix_ai_conversations_${userId}`;
}

function getActiveConvStorageKey(userId: string) {
    return `schedulix_ai_active_conv_${userId}`;
}

function createEmptyThread(): ConversationThread {
    const now = Date.now();
    return {
        id: `conv_${now}_${Math.random().toString(36).slice(2, 6)}`,
        title: "New Chat",
        createdAt: now,
        updatedAt: now,
        messages: [],
    };
}

function loadThreads(userId: string): ConversationThread[] {
    try {
        const raw = localStorage.getItem(getConvStorageKey(userId));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            return parsed.filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages));
        }
    } catch {
        // ignore corrupted storage
    }
    return [];
}

function saveThreads(userId: string, threads: ConversationThread[]) {
    try {
        // Keep up to 40 most recent conversations
        const trimmed = threads.slice(0, 40);
        localStorage.setItem(getConvStorageKey(userId), JSON.stringify(trimmed));
    } catch {
        // ignore quota issues
    }
}

function formatRelativeAge(ts: number): string {
    const diffMs = Math.max(0, Date.now() - ts);
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return "now";
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    return `${days}d`;
}

function makeTitleFromPrompt(prompt: string): string {
    const cleaned = prompt.replace(/\s+/g, " ").trim();
    if (cleaned.length <= 36) return cleaned;
    return cleaned.slice(0, 36).trimEnd() + "...";
}

function renderFormattedText(text: string) {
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
    const [drawerView, setDrawerView] = useState<DrawerView>("closed");
    const [showModelPicker, setShowModelPicker] = useState(false);
    const [modelSearch, setModelSearch] = useState("");
    const [hoveredModel, setHoveredModel] = useState<AgentModelOption | null>(null);

    const [selectedModelId, setSelectedModelId] = useState<string>(() => {
        const saved = localStorage.getItem(MODEL_STORAGE_KEY);
        if (saved && AGENT_MODELS.some((m) => m.id === saved)) return saved;
        return DEFAULT_MODEL_ID;
    });

    const [geminiKey, setGeminiKey] = useState<string>(() => localStorage.getItem("gemini_api_key") || "");
    const [openrouterKey, setOpenrouterKey] = useState<string>(() => localStorage.getItem("openrouter_api_key") || "");
    const [keysSavedFlash, setKeysSavedFlash] = useState(false);

    // Persistent conversation threads
    const [threads, setThreads] = useState<ConversationThread[]>([]);
    const [activeThreadId, setActiveThreadId] = useState<string>("");

    const [input, setInput] = useState("");
    const [isRunning, setIsRunning] = useState(false);
    const [liveSteps, setLiveSteps] = useState<AgentActionStep[]>([]);
    const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
    const confirmResolverRef = useRef<((approved: boolean) => void) | null>(null);
    const [openActionMsgIds, setOpenActionMsgIds] = useState<Record<string, boolean>>({});
    const [copiedId, setCopiedId] = useState<string | null>(null);

    const scrollRef = useRef<HTMLDivElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);

    // Load user's saved conversations when user changes
    useEffect(() => {
        if (!user) return;
        const stored = loadThreads(user.id);
        if (stored.length > 0) {
            setThreads(stored);
            const savedActive = localStorage.getItem(getActiveConvStorageKey(user.id));
            const match = stored.find((t) => t.id === savedActive);
            setActiveThreadId(match ? match.id : stored[0].id);
        } else {
            const initial = createEmptyThread();
            setThreads([initial]);
            setActiveThreadId(initial.id);
            saveThreads(user.id, [initial]);
        }
    }, [user?.id]);

    // Sync activeThreadId to localStorage
    useEffect(() => {
        if (user && activeThreadId) {
            localStorage.setItem(getActiveConvStorageKey(user.id), activeThreadId);
        }
    }, [user?.id, activeThreadId]);

    const activeThread =
        threads.find((t) => t.id === activeThreadId) || threads[0] || null;
    const messages = activeThread?.messages || [];

    const selectedModel =
        AGENT_MODELS.find((m) => m.id === selectedModelId) ||
        AGENT_MODELS.find((m) => m.id === DEFAULT_MODEL_ID) ||
        AGENT_MODELS[0];

    const activeProviderHasKey =
        selectedModel.provider === "gemini"
            ? Boolean(geminiKey.trim())
            : Boolean(openrouterKey.trim());

    const geminiKeyMode = geminiKey.trim().startsWith("AQ.")
        ? "Gemini Key (AQ.)"
        : geminiKey.trim().startsWith("AIza")
        ? "AI Studio (AIza)"
        : geminiKey.trim().length > 0
        ? "Custom Key"
        : null;

    useEffect(() => {
        if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
    }, [messages.length, liveSteps, isRunning, activeThreadId, pendingConfirm]);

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

    const updateAndPersistThreads = (updater: (prev: ConversationThread[]) => ConversationThread[]) => {
        setThreads((prev) => {
            const next = updater(prev);
            saveThreads(user.id, next);
            return next;
        });
    };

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
            setDrawerView("closed");
        }, 650);
    };

    const handleNewConversation = () => {
        if (isRunning) return;
        // If current active thread is already empty, just close drawer
        if (activeThread && activeThread.messages.length === 0) {
            setDrawerView("closed");
            return;
        }
        const fresh = createEmptyThread();
        updateAndPersistThreads((prev) => [fresh, ...prev]);
        setActiveThreadId(fresh.id);
        setLiveSteps([]);
        setOpenActionMsgIds({});
        setDrawerView("closed");
    };

    const handleSelectConversation = (threadId: string) => {
        if (isRunning) return;
        setActiveThreadId(threadId);
        setOpenActionMsgIds({});
        setDrawerView("closed");
    };

    const handleDeleteConversation = (e: React.MouseEvent, threadId: string) => {
        e.stopPropagation();
        if (isRunning) return;
        updateAndPersistThreads((prev) => {
            const remaining = prev.filter((t) => t.id !== threadId);
            if (remaining.length === 0) {
                const fresh = createEmptyThread();
                setActiveThreadId(fresh.id);
                return [fresh];
            }
            if (threadId === activeThreadId) {
                setActiveThreadId(remaining[0].id);
            }
            return remaining;
        });
    };

    const handleSend = async (promptOverride?: string) => {
        const text = (promptOverride ?? input).trim();
        if (!text || isRunning) return;

        if (!activeProviderHasKey) {
            setDrawerView("settings");
            return;
        }

        // Ensure we have a target thread
        let targetId = activeThreadId;
        if (!targetId || !threads.some((t) => t.id === targetId)) {
            const fresh = createEmptyThread();
            targetId = fresh.id;
            updateAndPersistThreads((prev) => [fresh, ...prev]);
            setActiveThreadId(targetId);
        }

        const priorHistory = [...messages];

        const userMsg: ChatMessage = {
            id: `u_${Date.now()}`,
            role: "user",
            content: text,
            timestamp: Date.now(),
        };

        updateAndPersistThreads((prev) =>
            prev
                .map((t) => {
                    if (t.id !== targetId) return t;
                    const isFirstMsg = t.messages.length === 0;
                    return {
                        ...t,
                        title: isFirstMsg ? makeTitleFromPrompt(text) : t.title,
                        updatedAt: Date.now(),
                        messages: [...t.messages, userMsg],
                    };
                })
                .sort((a, b) => b.updatedAt - a.updatedAt)
        );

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
                requestConfirmation: (pending) => {
                    return new Promise<boolean>((resolve) => {
                        confirmResolverRef.current = resolve;
                        setPendingConfirm(pending);
                    });
                },
            });

            const assistantMsg: ChatMessage = {
                id: `a_${Date.now()}`,
                role: "assistant",
                content: result.reply,
                timestamp: Date.now(),
                actions: result.actions,
            };

            updateAndPersistThreads((prev) =>
                prev.map((t) =>
                    t.id === targetId
                        ? { ...t, updatedAt: Date.now(), messages: [...t.messages, assistantMsg] }
                        : t
                )
            );
        } catch (err: any) {
            const errorMsg: ChatMessage = {
                id: `e_${Date.now()}`,
                role: "assistant",
                content: err?.message || "Something went wrong while running the agent.",
                timestamp: Date.now(),
                actions: liveSteps.length > 0 ? [...liveSteps] : undefined,
                error: true,
            };
            updateAndPersistThreads((prev) =>
                prev.map((t) =>
                    t.id === targetId
                        ? { ...t, updatedAt: Date.now(), messages: [...t.messages, errorMsg] }
                        : t
                )
            );
        } finally {
            setIsRunning(false);
            setLiveSteps([]);
            setPendingConfirm(null);
            confirmResolverRef.current = null;
        }
    };

    const handleConfirmDecision = (approved: boolean) => {
        const resolver = confirmResolverRef.current;
        confirmResolverRef.current = null;
        setPendingConfirm(null);
        resolver?.(approved);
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
            m.group.toLowerCase().includes(modelSearch.toLowerCase())
    );
    const geminiModels = filteredModels.filter((m) => m.provider === "gemini");
    const openrouterModels = filteredModels.filter((m) => m.provider === "openrouter");
    const previewModel = hoveredModel || selectedModel;

    return (
        <aside className={`ai-sidebar ${expanded ? "expanded" : ""}`}>
            {/* ── Top Brand Strip ── */}
            <div className="ai-sidebar-top">
                <div className="ai-header-brand">
                    <div className="ai-brand-pill">
                        <Sparkles size={14} />
                        <span>AI</span>
                        <span
                            className="ai-status-dot"
                            title={activeProviderHasKey ? "Connected" : "API key needed"}
                        />
                    </div>
                    <span className={`ai-role-pill ${isPrivileged ? "role-admin" : "role-student"}`}>
                        {role === "super_admin"
                            ? `Super Admin · ${toolCount} tools`
                            : role === "admin"
                            ? `CR Mode · ${toolCount} tools`
                            : `Student · ${toolCount} tools`}
                    </span>
                </div>

                <button className="ai-icon-btn" onClick={onClose} title="Close AI sidebar">
                    <X size={16} />
                </button>
            </div>

            {/* ── Sub-Header: Conversation History Trigger + Action Icons ── */}
            <div className="ai-sidebar-header">
                <button
                    type="button"
                    className="ai-history-trigger"
                    onClick={() => setDrawerView((v) => (v === "history" ? "closed" : "history"))}
                    title="View past conversations"
                >
                    <History size={15} style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
                    <span className="ai-history-trigger-title">
                        {activeThread?.title || "New Chat"}
                    </span>
                    <ChevronRight size={14} style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
                </button>

                <div className="ai-header-actions">
                    <button
                        className="ai-icon-btn"
                        onClick={handleNewConversation}
                        title="New conversation"
                        disabled={isRunning}
                    >
                        <Plus size={16} />
                    </button>
                    <button
                        className={`ai-icon-btn ${drawerView === "settings" ? "active" : ""}`}
                        onClick={() => setDrawerView((v) => (v === "settings" ? "closed" : "settings"))}
                        title="API Keys & Settings"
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
                </div>
            </div>

            {/* ── Horizontal Slide-Out Drawer Backdrop ── */}
            {drawerView !== "closed" && (
                <div
                    className="ai-drawer-backdrop"
                    onClick={() => setDrawerView("closed")}
                />
            )}

            {/* ── Horizontal Slide-Out Drawer (Conversations + Settings) ── */}
            <div className={`ai-slide-drawer ${drawerView !== "closed" ? "open" : ""}`}>
                {drawerView === "settings" ? (
                    <>
                        <div className="ai-drawer-top">
                            <button
                                type="button"
                                className="ai-drawer-back"
                                onClick={() => setDrawerView("history")}
                            >
                                <ChevronLeft size={15} />
                                <span>Conversations</span>
                            </button>
                            <button
                                type="button"
                                className="ai-icon-btn"
                                onClick={() => setDrawerView("closed")}
                                title="Close drawer"
                            >
                                <X size={15} />
                            </button>
                        </div>

                        <div className="ai-drawer-settings-body">
                            <div>
                                <h4>AI Provider Settings</h4>
                                <p className="ai-drawer-settings-desc" style={{ marginTop: "0.25rem" }}>
                                    Keys are stored locally in your browser. Both Vertex Express (<code>AQ.</code>) and AI Studio (<code>AIza</code>) Gemini keys are supported automatically.
                                </p>
                            </div>

                            <div className="ai-settings-field">
                                <div className="ai-settings-label-row">
                                    <label>Google Gemini API Key</label>
                                    {geminiKeyMode && <span className="ai-key-badge">{geminiKeyMode}</span>}
                                </div>
                                <input
                                    type="password"
                                    value={geminiKey}
                                    onChange={(e) => setGeminiKey(e.target.value)}
                                    placeholder="AQ... or AIzaSy..."
                                />
                                <span className="ai-settings-note">
                                    Auto-routes <code>AQ.</code> keys to Vertex AI Express and <code>AIza</code> keys to AI Studio.
                                </span>
                            </div>

                            <div className="ai-settings-field">
                                <div className="ai-settings-label-row">
                                    <label>OpenRouter API Key</label>
                                    {openrouterKey.trim() && <span className="ai-key-badge">Connected</span>}
                                </div>
                                <input
                                    type="password"
                                    value={openrouterKey}
                                    onChange={(e) => setOpenrouterKey(e.target.value)}
                                    placeholder="sk-or-v1-..."
                                />
                                <span className="ai-settings-note">
                                    Powers free OpenRouter models like Nemotron 3 Ultra 550B and Nemotron 3.5 Super VL.
                                </span>
                            </div>

                            <button
                                type="button"
                                className="btn btn-primary"
                                style={{ width: "100%", marginTop: "0.25rem" }}
                                onClick={handleSaveKeys}
                            >
                                {keysSavedFlash ? "Saved!" : "Save API Keys"}
                            </button>
                        </div>
                    </>
                ) : (
                    <>
                        <div className="ai-drawer-top">
                            <button
                                type="button"
                                className="ai-icon-btn"
                                onClick={() => setDrawerView("closed")}
                                title="Close drawer"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <button
                            type="button"
                            className="ai-new-chat-btn"
                            onClick={handleNewConversation}
                        >
                            <Plus size={15} />
                            <span>New Conversation</span>
                        </button>

                        <div className="ai-drawer-section-head">
                            <span>Conversations</span>
                            <span>{threads.length}</span>
                        </div>

                        <div className="ai-conv-list">
                            {threads.map((thread) => (
                                <div
                                    key={thread.id}
                                    role="button"
                                    tabIndex={0}
                                    className={`ai-conv-item ${thread.id === activeThreadId ? "active" : ""}`}
                                    onClick={() => handleSelectConversation(thread.id)}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") handleSelectConversation(thread.id);
                                    }}
                                >
                                    <span className="ai-conv-title">{thread.title}</span>
                                    <span className="ai-conv-meta">
                                        <span className="ai-conv-age">
                                            {formatRelativeAge(thread.updatedAt)}
                                        </span>
                                        <button
                                            type="button"
                                            className="ai-conv-del"
                                            title="Delete conversation"
                                            onClick={(e) => handleDeleteConversation(e, thread.id)}
                                        >
                                            <Trash2 size={13} />
                                        </button>
                                    </span>
                                </div>
                            ))}
                        </div>

                        <div className="ai-drawer-footer">
                            <button
                                type="button"
                                className="ai-drawer-settings-btn"
                                onClick={() => setDrawerView("settings")}
                            >
                                <Settings size={15} />
                                <span>Settings</span>
                            </button>
                        </div>
                    </>
                )}
            </div>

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
                                <span>
                                    Add your {selectedModel.provider === "gemini" ? "Gemini" : "OpenRouter"} key to start.
                                </span>
                                <button
                                    className="btn btn-outline"
                                    style={{ padding: "0.25rem 0.55rem", fontSize: "0.72rem" }}
                                    onClick={() => setDrawerView("settings")}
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
                                    {pendingConfirm ? (
                                        <div className={`ai-confirm-card ${pendingConfirm.riskLevel}`}>
                                            <div className="ai-confirm-header">
                                                <div className="ai-confirm-title-row">
                                                    {pendingConfirm.riskLevel === "destructive" ? (
                                                        <ShieldAlert size={15} />
                                                    ) : (
                                                        <Layers size={15} />
                                                    )}
                                                    <span>{pendingConfirm.label}</span>
                                                </div>
                                                <span className={`ai-confirm-badge ${pendingConfirm.riskLevel}`}>
                                                    {pendingConfirm.riskLevel === "destructive" ? "Destructive" : "Bulk CR"}
                                                </span>
                                            </div>
                                            <div className="ai-confirm-body">
                                                <p className="ai-confirm-headline">{pendingConfirm.headline}</p>
                                                <ul className="ai-confirm-details">
                                                    {pendingConfirm.details.map((line, i) => (
                                                        <li key={i}>{line}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                            <div className="ai-confirm-actions">
                                                <button
                                                    type="button"
                                                    className="ai-confirm-btn-cancel"
                                                    onClick={() => handleConfirmDecision(false)}
                                                >
                                                    Cancel
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`ai-confirm-btn-approve ${pendingConfirm.riskLevel}`}
                                                    onClick={() => handleConfirmDecision(true)}
                                                >
                                                    {pendingConfirm.riskLevel === "destructive"
                                                        ? "Confirm Delete"
                                                        : "Confirm & Apply"}
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="ai-thinking-row">
                                            <Loader2 size={14} className="ai-action-icon running" />
                                            <span>
                                                {liveSteps.some((s) => s.status === "running")
                                                    ? "Executing tool..."
                                                    : "Reasoning..."}
                                            </span>
                                        </div>
                                    )}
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
                                    <div className="ai-model-group-label">GOOGLE GEMINI</div>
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
                                            <span className="ai-model-option-right">
                                                {m.id === selectedModel.id && <Check size={14} />}
                                                <Info size={13} style={{ color: "var(--fg-muted)" }} />
                                            </span>
                                        </button>
                                    ))}
                                </>
                            )}

                            {openrouterModels.length > 0 && (
                                <>
                                    <div className="ai-model-group-label">OPENROUTER (FREE)</div>
                                    {openrouterModels.map((m) => (
                                        <button
                                            key={m.id}
                                            className={`ai-model-option ${m.id === selectedModel.id ? "selected" : ""}`}
                                            onClick={() => handleSelectModel(m)}
                                            onMouseEnter={() => setHoveredModel(m)}
                                            onMouseLeave={() => setHoveredModel(null)}
                                        >
                                            <span className="ai-model-option-left">
                                                <Cpu size={14} style={{ color: "#0f172a", flexShrink: 0 }} />
                                                <span>{m.name}</span>
                                            </span>
                                            <span className="ai-model-option-right">
                                                {m.id === selectedModel.id && <Check size={14} />}
                                                <Info size={13} style={{ color: "var(--fg-muted)" }} />
                                            </span>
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
                            {selectedModel.provider === "gemini" ? (
                                <Sparkles size={13} style={{ color: "#6366f1", flexShrink: 0 }} />
                            ) : (
                                <Cpu size={13} style={{ color: "#0f172a", flexShrink: 0 }} />
                            )}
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
                            {isRunning ? (
                                <Loader2 size={15} className="ai-action-icon running" style={{ color: "#fff" }} />
                            ) : (
                                <ArrowUp size={15} />
                            )}
                        </button>
                    </div>
                </div>
            </div>
        </aside>
    );
};
