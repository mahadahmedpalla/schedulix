import { supabase } from "./supabase.ts";

export type UserRole = "super_admin" | "admin" | "student" | null;

export interface AgentRuntimeContext {
    userId: string;
    userEmail: string;
    role: UserRole;
    batchId: string | null;
    batchCode: string | null;
}

export interface AgentToolParameterProperty {
    type: "string" | "number" | "boolean" | "array" | "object";
    description: string;
    enum?: string[];
    items?: {
        type: "string" | "number" | "boolean" | "object";
        properties?: Record<string, AgentToolParameterProperty>;
        required?: string[];
    };
}

export interface AgentToolDefinition {
    name: string;
    label: string;
    category: "read" | "personal_write" | "admin_write";
    requiresConfirmation?: boolean;
    riskLevel?: "destructive" | "bulk";
    description: string;
    parameters: {
        type: "object";
        properties: Record<string, AgentToolParameterProperty>;
        required?: string[];
    };
    execute: (args: Record<string, any>, ctx: AgentRuntimeContext) => Promise<{
        ok: boolean;
        mutated?: boolean;
        summary: string;
        data?: any;
        error?: string;
    }>;
}

function getTodayIso(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function addDays(isoDate: string, days: number): string {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + days);
    const ny = dt.getFullYear();
    const nm = String(dt.getMonth() + 1).padStart(2, "0");
    const nd = String(dt.getDate()).padStart(2, "0");
    return `${ny}-${nm}-${nd}`;
}

function getDayName(isoDate: string): string {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString("en-US", { weekday: "long" });
}

async function fetchUserSubscribedSubjects(ctx: AgentRuntimeContext) {
    // For students, use active subscriptions; for admins/super_admins, also include batch subjects
    const { data: subsData } = await supabase
        .from("student_subject_subscriptions")
        .select("subject_id, is_active, subjects(id, name, color, batch_id)")
        .eq("student_id", ctx.userId);

    const activeSubscribed = (subsData || [])
        .filter((s: any) => s.is_active)
        .map((s: any) => (Array.isArray(s.subjects) ? s.subjects[0] : s.subjects))
        .filter(Boolean);

    if (ctx.role === "admin" && ctx.batchId) {
        const { data: batchSubs } = await supabase
            .from("subjects")
            .select("id, name, color, batch_id")
            .eq("batch_id", ctx.batchId)
            .order("name");

        const map = new Map<string, any>();
        for (const s of activeSubscribed) map.set(s.id, s);
        for (const s of batchSubs || []) map.set(s.id, s);
        return Array.from(map.values());
    }

    if (ctx.role === "super_admin") {
        const { data: allSubs } = await supabase
            .from("subjects")
            .select("id, name, color, batch_id")
            .order("name");
        return allSubs || [];
    }

    return activeSubscribed;
}

async function resolveSubjectId(
    subjectInput: string | undefined,
    ctx: AgentRuntimeContext
): Promise<{ id: string; name: string } | null> {
    if (!subjectInput) return null;
    const subjects = await fetchUserSubscribedSubjects(ctx);
    const exactId = subjects.find((s: any) => s.id === subjectInput);
    if (exactId) return { id: exactId.id, name: exactId.name };

    const needle = subjectInput.trim().toLowerCase();
    const exactName = subjects.find((s: any) => s.name.toLowerCase() === needle);
    if (exactName) return { id: exactName.id, name: exactName.name };

    const partial = subjects.find(
        (s: any) =>
            s.name.toLowerCase().includes(needle) ||
            needle.includes(s.name.toLowerCase())
    );
    if (partial) return { id: partial.id, name: partial.name };

    // Acronym match (e.g. "DBMS" -> "Database Management Systems")
    const acronymMatch = subjects.find((s: any) => {
        const acronym = s.name
            .split(/\s+/)
            .map((w: string) => w[0]?.toLowerCase() || "")
            .join("");
        return acronym === needle || acronym.includes(needle);
    });
    if (acronymMatch) return { id: acronymMatch.id, name: acronymMatch.name };

    return null;
}

async function resolveEventTypeId(typeInput: string | undefined): Promise<{ id: string; name: string } | null> {
    if (!typeInput) return null;
    const { data: types } = await supabase.from("event_types").select("id, name");
    if (!types) return null;

    const exactId = types.find((t) => t.id === typeInput);
    if (exactId) return exactId;

    const needle = typeInput.trim().toLowerCase();
    const exactName = types.find((t) => t.name.toLowerCase() === needle);
    if (exactName) return exactName;

    const partial = types.find(
        (t) => t.name.toLowerCase().includes(needle) || needle.includes(t.name.toLowerCase())
    );
    return partial || null;
}

async function fetchCombinedEvents(
    ctx: AgentRuntimeContext,
    opts: {
        startDate?: string;
        endDate?: string;
        subjectFilter?: string;
        eventTypeFilter?: string;
        scope?: "all" | "academic" | "personal";
        searchQuery?: string;
        onlyIncomplete?: boolean;
    }
) {
    const subjects = await fetchUserSubscribedSubjects(ctx);
    const validSubjectIds = subjects.map((s: any) => s.id);
    const scope = opts.scope || "all";

    const academicPromise =
        scope !== "personal" && validSubjectIds.length > 0
            ? (() => {
                  let q = supabase
                      .from("events")
                      .select("id, title, description, date, subject_id, type_id, file_url, subjects(id, name, color), event_types(id, name)")
                      .in("subject_id", validSubjectIds)
                      .order("date", { ascending: true });
                  if (opts.startDate) q = q.gte("date", opts.startDate);
                  if (opts.endDate) q = q.lte("date", opts.endDate);
                  return q;
              })()
            : Promise.resolve({ data: [] as any[], error: null });

    const personalPromise =
        scope !== "academic"
            ? (() => {
                  let q = supabase
                      .from("personal_events")
                      .select("id, title, description, date, subject_id, subjects(id, name, color)")
                      .eq("user_id", ctx.userId)
                      .order("date", { ascending: true });
                  if (opts.startDate) q = q.gte("date", opts.startDate);
                  if (opts.endDate) q = q.lte("date", opts.endDate);
                  return q;
              })()
            : Promise.resolve({ data: [] as any[], error: null });

    const completionsPromise = supabase
        .from("global_event_completions")
        .select("event_id")
        .eq("user_id", ctx.userId);

    const [acadRes, persRes, compRes] = await Promise.all([
        academicPromise,
        personalPromise,
        completionsPromise,
    ]);

    const completedIds = new Set((compRes.data || []).map((c: any) => c.event_id));

    let combined: any[] = [];

    for (const e of acadRes.data || []) {
        const subj = Array.isArray(e.subjects) ? e.subjects[0] : e.subjects;
        const etype = Array.isArray(e.event_types) ? e.event_types[0] : e.event_types;
        combined.push({
            id: e.id,
            title: e.title,
            description: e.description || "",
            date: e.date,
            day: getDayName(e.date),
            scope: "academic",
            is_global: true,
            subject_id: e.subject_id,
            subject: subj?.name || "General",
            event_type: etype?.name || "General",
            type_id: e.type_id,
            is_completed: completedIds.has(e.id),
            has_attachment: Boolean(e.file_url),
        });
    }

    for (const e of persRes.data || []) {
        const subj = Array.isArray(e.subjects) ? e.subjects[0] : e.subjects;
        combined.push({
            id: e.id,
            title: e.title,
            description: e.description || "",
            date: e.date,
            day: getDayName(e.date),
            scope: "personal",
            is_global: false,
            subject_id: e.subject_id,
            subject: subj?.name || "Personal",
            event_type: "Personal",
            type_id: null,
            is_completed: false,
            has_attachment: false,
        });
    }

    if (opts.subjectFilter) {
        const resolved = await resolveSubjectId(opts.subjectFilter, ctx);
        const needle = opts.subjectFilter.toLowerCase();
        combined = combined.filter((e) =>
            resolved
                ? e.subject_id === resolved.id
                : e.subject.toLowerCase().includes(needle)
        );
    }

    if (opts.eventTypeFilter) {
        const needle = opts.eventTypeFilter.toLowerCase();
        combined = combined.filter((e) => e.event_type.toLowerCase().includes(needle));
    }

    if (opts.searchQuery) {
        const needle = opts.searchQuery.toLowerCase();
        combined = combined.filter(
            (e) =>
                (e.title || "").toLowerCase().includes(needle) ||
                (e.description || "").toLowerCase().includes(needle) ||
                (e.subject || "").toLowerCase().includes(needle) ||
                (e.event_type || "").toLowerCase().includes(needle)
        );
    }

    if (opts.onlyIncomplete) {
        combined = combined.filter((e) => !e.is_completed);
    }

    combined.sort((a, b) => a.date.localeCompare(b.date));
    return combined;
}

// ── Shared Student + Admin Tools ───────────────────────────────────────────

const getUserContextTool: AgentToolDefinition = {
    name: "get_user_context",
    label: "Inspect user & subjects",
    category: "read",
    description:
        "Returns the current user's role, cohort/batch info, today's date, subscribed subjects (with IDs), and available event types. Call this when you need subject IDs, event type IDs, or batch info.",
    parameters: {
        type: "object",
        properties: {},
    },
    execute: async (_args, ctx) => {
        const [subjects, typesRes] = await Promise.all([
            fetchUserSubscribedSubjects(ctx),
            supabase.from("event_types").select("id, name").order("name"),
        ]);

        const today = getTodayIso();
        return {
            ok: true,
            summary: `Loaded ${subjects.length} subjects and ${(typesRes.data || []).length} event types`,
            data: {
                today,
                day_of_week: getDayName(today),
                user_email: ctx.userEmail,
                role: ctx.role || "student",
                batch_id: ctx.batchId,
                batch_code: ctx.batchCode,
                subjects: subjects.map((s: any) => ({ id: s.id, name: s.name, color: s.color })),
                event_types: typesRes.data || [],
            },
        };
    },
};

const queryCalendarEventsTool: AgentToolDefinition = {
    name: "query_calendar_events",
    label: "Query calendar events",
    category: "read",
    description:
        "Queries the student's live calendar (both global academic events and personal events) with flexible filtering by date range, subject, event type, scope, or keyword.",
    parameters: {
        type: "object",
        properties: {
            start_date: {
                type: "string",
                description: "Inclusive start date in YYYY-MM-DD format. Omit for no lower bound.",
            },
            end_date: {
                type: "string",
                description: "Inclusive end date in YYYY-MM-DD format. Omit for no upper bound.",
            },
            subject: {
                type: "string",
                description: "Optional subject name, acronym (e.g. DBMS, OS), or subject ID to filter by.",
            },
            event_type: {
                type: "string",
                description: "Optional event type name to filter by (e.g. Quiz, Exam, Assignment, Lab).",
            },
            scope: {
                type: "string",
                enum: ["all", "academic", "personal"],
                description: "Filter by academic (global) events, personal events, or all.",
            },
            search_query: {
                type: "string",
                description: "Optional keyword search across title, description, subject, and event type.",
            },
            only_incomplete: {
                type: "boolean",
                description: "If true, exclude completed academic events.",
            },
        },
    },
    execute: async (args, ctx) => {
        const events = await fetchCombinedEvents(ctx, {
            startDate: args.start_date,
            endDate: args.end_date,
            subjectFilter: args.subject,
            eventTypeFilter: args.event_type,
            scope: args.scope,
            searchQuery: args.search_query,
            onlyIncomplete: args.only_incomplete,
        });

        return {
            ok: true,
            summary: `Found ${events.length} event${events.length === 1 ? "" : "s"}`,
            data: {
                count: events.length,
                events: events.slice(0, 80),
                truncated: events.length > 80,
            },
        };
    },
};

const analyzeScheduleTool: AgentToolDefinition = {
    name: "analyze_schedule",
    label: "Analyze schedule & free slots",
    category: "read",
    description:
        "Analyzes workload, busiest days, free days (days with zero events), subject breakdown, and completion stats over a date window (defaults to today through +14 days).",
    parameters: {
        type: "object",
        properties: {
            start_date: {
                type: "string",
                description: "Start date YYYY-MM-DD (defaults to today).",
            },
            end_date: {
                type: "string",
                description: "End date YYYY-MM-DD (defaults to 14 days from start_date).",
            },
        },
    },
    execute: async (args, ctx) => {
        const start = args.start_date || getTodayIso();
        const end = args.end_date || addDays(start, 14);
        const events = await fetchCombinedEvents(ctx, { startDate: start, endDate: end });

        const byDate: Record<string, any[]> = {};
        const bySubject: Record<string, number> = {};
        const byType: Record<string, number> = {};
        let completedCount = 0;

        for (const e of events) {
            if (!byDate[e.date]) byDate[e.date] = [];
            byDate[e.date].push(e);
            bySubject[e.subject] = (bySubject[e.subject] || 0) + 1;
            byType[e.event_type] = (byType[e.event_type] || 0) + 1;
            if (e.is_completed) completedCount++;
        }

        const freeDays: { date: string; day: string }[] = [];
        const busyDays: { date: string; day: string; count: number; titles: string[] }[] = [];

        let cursor = start;
        let safety = 0;
        while (cursor <= end && safety < 62) {
            const dayEvents = byDate[cursor] || [];
            if (dayEvents.length === 0) {
                freeDays.push({ date: cursor, day: getDayName(cursor) });
            } else {
                busyDays.push({
                    date: cursor,
                    day: getDayName(cursor),
                    count: dayEvents.length,
                    titles: dayEvents.map((e) => `${e.subject}: ${e.title}`),
                });
            }
            cursor = addDays(cursor, 1);
            safety++;
        }

        busyDays.sort((a, b) => b.count - a.count);

        return {
            ok: true,
            summary: `Analyzed ${start} to ${end}: ${events.length} events, ${freeDays.length} free days`,
            data: {
                window: { start, end },
                total_events: events.length,
                completed_events: completedCount,
                by_subject: bySubject,
                by_type: byType,
                busiest_days: busyDays.slice(0, 7),
                free_days: freeDays,
            },
        };
    },
};

const listCohortsAndSubscriptionsTool: AgentToolDefinition = {
    name: "list_cohorts_and_subscriptions",
    label: "Inspect courses & cohorts",
    category: "read",
    description:
        "Lists the student's active and dropped subject subscriptions, pending/rejected course link requests, and available batches/cohorts in the system.",
    parameters: {
        type: "object",
        properties: {},
    },
    execute: async (_args, ctx) => {
        const [subsRes, reqsRes, batchesRes] = await Promise.all([
            supabase
                .from("student_subject_subscriptions")
                .select("id, is_active, subjects(id, name, batch_id)")
                .eq("student_id", ctx.userId),
            supabase
                .from("student_subject_requests")
                .select("id, status, notes, subjects(name)")
                .eq("student_id", ctx.userId),
            supabase.from("batches").select("id, batch_code, batch_year, session, section").order("batch_code"),
        ]);

        return {
            ok: true,
            summary: `Loaded ${(subsRes.data || []).length} subscriptions and ${(batchesRes.data || []).length} cohorts`,
            data: {
                subscriptions: (subsRes.data || []).map((s: any) => {
                    const subj = Array.isArray(s.subjects) ? s.subjects[0] : s.subjects;
                    return {
                        id: s.id,
                        subject_name: subj?.name,
                        is_active: s.is_active,
                    };
                }),
                link_requests: reqsRes.data || [],
                batches: batchesRes.data || [],
            },
        };
    },
};

const createPersonalEventTool: AgentToolDefinition = {
    name: "create_personal_event",
    label: "Create personal event",
    category: "personal_write",
    description:
        "Creates a new personal event on the user's own calendar (only visible to this user). Use this for study sessions, reminders, personal deadlines, or revision blocks.",
    parameters: {
        type: "object",
        properties: {
            title: { type: "string", description: "Short clear title of the personal event." },
            date: { type: "string", description: "Date in YYYY-MM-DD format." },
            subject: {
                type: "string",
                description: "Optional subject name/acronym/ID to associate with the personal event. Leave empty for general personal event.",
            },
            description: { type: "string", description: "Optional notes or details." },
        },
        required: ["title", "date"],
    },
    execute: async (args, ctx) => {
        const resolvedSubj = args.subject ? await resolveSubjectId(args.subject, ctx) : null;
        const { data, error } = await supabase
            .from("personal_events")
            .insert([
                {
                    title: args.title,
                    date: args.date,
                    subject_id: resolvedSubj?.id || null,
                    description: args.description || "",
                    user_id: ctx.userId,
                },
            ])
            .select("id, title, date, description")
            .single();

        if (error) {
            return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
        }

        return {
            ok: true,
            mutated: true,
            summary: `Created personal event "${data.title}" on ${data.date}`,
            data: { ...data, subject: resolvedSubj?.name || "Personal" },
        };
    },
};

const updatePersonalEventTool: AgentToolDefinition = {
    name: "update_personal_event",
    label: "Update personal event",
    category: "personal_write",
    description:
        "Updates an existing personal event belonging to the user. Always query_calendar_events first to get the exact event_id.",
    parameters: {
        type: "object",
        properties: {
            event_id: { type: "string", description: "Exact UUID of the personal event to update." },
            title: { type: "string", description: "New title (optional)." },
            date: { type: "string", description: "New date in YYYY-MM-DD (optional)." },
            description: { type: "string", description: "New description (optional)." },
            subject: { type: "string", description: "New subject name/ID (optional)." },
        },
        required: ["event_id"],
    },
    execute: async (args, ctx) => {
        const updates: Record<string, any> = {};
        if (args.title !== undefined) updates.title = args.title;
        if (args.date !== undefined) updates.date = args.date;
        if (args.description !== undefined) updates.description = args.description;
        if (args.subject !== undefined) {
            const resolved = await resolveSubjectId(args.subject, ctx);
            updates.subject_id = resolved?.id || null;
        }

        const { data, error } = await supabase
            .from("personal_events")
            .update(updates)
            .eq("id", args.event_id)
            .eq("user_id", ctx.userId)
            .select("id, title, date")
            .single();

        if (error) {
            return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
        }

        return {
            ok: true,
            mutated: true,
            summary: `Updated personal event "${data.title}" (${data.date})`,
            data,
        };
    },
};

const deletePersonalEventTool: AgentToolDefinition = {
    name: "delete_personal_event",
    label: "Delete personal event",
    category: "personal_write",
    description:
        "Deletes a personal event belonging to the user. Always query_calendar_events first to confirm the exact event_id.",
    parameters: {
        type: "object",
        properties: {
            event_id: { type: "string", description: "Exact UUID of the personal event to delete." },
        },
        required: ["event_id"],
    },
    execute: async (args, ctx) => {
        const { error } = await supabase
            .from("personal_events")
            .delete()
            .eq("id", args.event_id)
            .eq("user_id", ctx.userId);

        if (error) {
            return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
        }

        return {
            ok: true,
            mutated: true,
            summary: `Deleted personal event`,
            data: { deleted_id: args.event_id },
        };
    },
};

const toggleEventCompletionTool: AgentToolDefinition = {
    name: "toggle_event_completion",
    label: "Mark event complete/incomplete",
    category: "personal_write",
    description: "Marks an academic (global) event as completed or incomplete for the current student.",
    parameters: {
        type: "object",
        properties: {
            event_id: { type: "string", description: "UUID of the academic event." },
            completed: { type: "boolean", description: "true to mark completed, false to unmark." },
        },
        required: ["event_id", "completed"],
    },
    execute: async (args, ctx) => {
        if (args.completed) {
            const { error } = await supabase
                .from("global_event_completions")
                .upsert({ event_id: args.event_id, user_id: ctx.userId }, { onConflict: "event_id,user_id" });
            if (error) {
                return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
            }
            return {
                ok: true,
                mutated: true,
                summary: "Marked event as completed",
                data: { event_id: args.event_id, completed: true },
            };
        } else {
            const { error } = await supabase
                .from("global_event_completions")
                .delete()
                .eq("event_id", args.event_id)
                .eq("user_id", ctx.userId);
            if (error) {
                return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
            }
            return {
                ok: true,
                mutated: true,
                summary: "Marked event as incomplete",
                data: { event_id: args.event_id, completed: false },
            };
        }
    },
};

// ── Privileged CR / Admin / Super Admin Tools ──────────────────────────────

const createGlobalEventTool: AgentToolDefinition = {
    name: "create_global_event",
    label: "Create global batch event",
    category: "admin_write",
    description:
        "[CR / Admin only] Creates a global academic event visible to all students subscribed to that subject (e.g., Quiz, Exam, Assignment, Lab, Lecture).",
    parameters: {
        type: "object",
        properties: {
            title: { type: "string", description: "Professional event title." },
            date: { type: "string", description: "Event date in YYYY-MM-DD format." },
            subject: { type: "string", description: "Subject name, acronym, or subject UUID." },
            event_type: { type: "string", description: "Optional event type name or UUID (e.g. Quiz, Assignment, Exam)." },
            description: { type: "string", description: "Optional syllabus, room number, or details." },
        },
        required: ["title", "date", "subject"],
    },
    execute: async (args, ctx) => {
        const subj = await resolveSubjectId(args.subject, ctx);
        if (!subj) {
            return {
                ok: false,
                summary: `Subject "${args.subject}" not found`,
                error: `Could not match subject "${args.subject}" in your batch. Call get_user_context to see valid subjects.`,
            };
        }

        const etype = args.event_type ? await resolveEventTypeId(args.event_type) : null;

        const { data, error } = await supabase
            .from("events")
            .insert([
                {
                    title: args.title,
                    date: args.date,
                    subject_id: subj.id,
                    type_id: etype?.id || null,
                    description: args.description || "",
                    is_global: true,
                    file_url: "",
                },
            ])
            .select("id, title, date")
            .single();

        if (error) {
            return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
        }

        return {
            ok: true,
            mutated: true,
            summary: `Published "${data.title}" (${subj.name}) on ${data.date}`,
            data: { ...data, subject: subj.name, event_type: etype?.name || "General" },
        };
    },
};

const bulkCreateGlobalEventsTool: AgentToolDefinition = {
    name: "bulk_create_global_events",
    label: "Bulk-create global events",
    category: "admin_write",
    requiresConfirmation: true,
    riskLevel: "bulk",
    description:
        "[CR / Admin only] Creates multiple global academic events in one batch (great for importing an exam schedule, weekly quizzes, or syllabus milestones).",
    parameters: {
        type: "object",
        properties: {
            events: {
                type: "array",
                description: "List of global events to create.",
                items: {
                    type: "object",
                    properties: {
                        title: { type: "string", description: "Event title" },
                        date: { type: "string", description: "YYYY-MM-DD" },
                        subject: { type: "string", description: "Subject name, acronym, or UUID" },
                        event_type: { type: "string", description: "Optional event type name or UUID" },
                        description: { type: "string", description: "Optional description" },
                    },
                    required: ["title", "date", "subject"],
                },
            },
        },
        required: ["events"],
    },
    execute: async (args, ctx) => {
        const list = Array.isArray(args.events) ? args.events : [];
        if (list.length === 0) {
            return { ok: false, summary: "No events provided", error: "events array is empty" };
        }

        const rows: any[] = [];
        const errors: string[] = [];

        for (const item of list) {
            const subj = await resolveSubjectId(item.subject, ctx);
            if (!subj) {
                errors.push(`Unknown subject "${item.subject}" for "${item.title}"`);
                continue;
            }
            const etype = item.event_type ? await resolveEventTypeId(item.event_type) : null;
            rows.push({
                title: item.title,
                date: item.date,
                subject_id: subj.id,
                type_id: etype?.id || null,
                description: item.description || "",
                is_global: true,
                file_url: "",
            });
        }

        if (rows.length === 0) {
            return { ok: false, summary: "No valid events to insert", error: errors.join("; ") };
        }

        const { data, error } = await supabase
            .from("events")
            .insert(rows)
            .select("id, title, date");

        if (error) {
            return { ok: false, summary: `Bulk insert failed: ${error.message}`, error: error.message };
        }

        return {
            ok: true,
            mutated: true,
            summary: `Created ${data?.length || 0} global events${errors.length ? ` (${errors.length} skipped)` : ""}`,
            data: { created: data, skipped_errors: errors },
        };
    },
};

const updateGlobalEventTool: AgentToolDefinition = {
    name: "update_global_event",
    label: "Update global batch event",
    category: "admin_write",
    description:
        "[CR / Admin only] Updates an existing global academic event (reschedule, rename, change description/subject/type). Always query_calendar_events first to get the exact event_id.",
    parameters: {
        type: "object",
        properties: {
            event_id: { type: "string", description: "Exact UUID of the global event." },
            title: { type: "string", description: "New title (optional)." },
            date: { type: "string", description: "New date YYYY-MM-DD (optional)." },
            description: { type: "string", description: "New description (optional)." },
            subject: { type: "string", description: "New subject name/ID (optional)." },
            event_type: { type: "string", description: "New event type name/ID (optional)." },
        },
        required: ["event_id"],
    },
    execute: async (args, ctx) => {
        const updates: Record<string, any> = {};
        if (args.title !== undefined) updates.title = args.title;
        if (args.date !== undefined) updates.date = args.date;
        if (args.description !== undefined) updates.description = args.description;
        if (args.subject !== undefined) {
            const subj = await resolveSubjectId(args.subject, ctx);
            if (!subj) return { ok: false, summary: `Subject not found`, error: `Unknown subject: ${args.subject}` };
            updates.subject_id = subj.id;
        }
        if (args.event_type !== undefined) {
            const etype = await resolveEventTypeId(args.event_type);
            updates.type_id = etype?.id || null;
        }

        const { data, error } = await supabase
            .from("events")
            .update(updates)
            .eq("id", args.event_id)
            .select("id, title, date")
            .single();

        if (error) {
            return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
        }

        return {
            ok: true,
            mutated: true,
            summary: `Updated "${data.title}" (${data.date})`,
            data,
        };
    },
};

const deleteGlobalEventTool: AgentToolDefinition = {
    name: "delete_global_event",
    label: "Delete global batch event",
    category: "admin_write",
    requiresConfirmation: true,
    riskLevel: "destructive",
    description:
        "[CR / Admin only] Permanently deletes a global academic event. Always query_calendar_events first to verify the exact event_id.",
    parameters: {
        type: "object",
        properties: {
            event_id: { type: "string", description: "Exact UUID of the global event to delete." },
        },
        required: ["event_id"],
    },
    execute: async (args) => {
        const { error } = await supabase.from("events").delete().eq("id", args.event_id);
        if (error) {
            return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
        }
        return {
            ok: true,
            mutated: true,
            summary: `Deleted global event`,
            data: { deleted_id: args.event_id },
        };
    },
};

const rescheduleEventsByOffsetTool: AgentToolDefinition = {
    name: "reschedule_events_by_offset",
    label: "Bulk-shift global events",
    category: "admin_write",
    requiresConfirmation: true,
    riskLevel: "bulk",
    description:
        "[CR / Admin only] Shifts all matching global academic events in a date range forward or backward by a number of days (e.g. university holiday postponement).",
    parameters: {
        type: "object",
        properties: {
            start_date: { type: "string", description: "Start date YYYY-MM-DD of events to shift." },
            end_date: { type: "string", description: "End date YYYY-MM-DD of events to shift." },
            days_offset: {
                type: "number",
                description: "Number of days to shift (positive = postpone later, negative = move earlier).",
            },
            subject: { type: "string", description: "Optional subject name/acronym/ID to limit the shift." },
            event_type: { type: "string", description: "Optional event type to limit the shift." },
        },
        required: ["start_date", "end_date", "days_offset"],
    },
    execute: async (args, ctx) => {
        const matching = await fetchCombinedEvents(ctx, {
            startDate: args.start_date,
            endDate: args.end_date,
            subjectFilter: args.subject,
            eventTypeFilter: args.event_type,
            scope: "academic",
        });

        if (matching.length === 0) {
            return {
                ok: true,
                summary: "No matching global events found to shift",
                data: { shifted: 0 },
            };
        }

        const offset = Number(args.days_offset);
        const results: any[] = [];
        for (const ev of matching) {
            const newDate = addDays(ev.date, offset);
            const { error } = await supabase
                .from("events")
                .update({ date: newDate })
                .eq("id", ev.id);
            if (!error) {
                results.push({ id: ev.id, title: ev.title, old_date: ev.date, new_date: newDate });
            }
        }

        return {
            ok: true,
            mutated: results.length > 0,
            summary: `Shifted ${results.length} event${results.length === 1 ? "" : "s"} by ${offset > 0 ? "+" : ""}${offset} day(s)`,
            data: { shifted: results.length, events: results },
        };
    },
};

const manageSubjectTool: AgentToolDefinition = {
    name: "manage_subject",
    label: "Manage batch subjects",
    category: "admin_write",
    description:
        "[CR / Admin only] Creates or updates a subject in the CR's batch.",
    parameters: {
        type: "object",
        properties: {
            action: { type: "string", enum: ["create", "update"], description: "Whether to create or update a subject." },
            name: { type: "string", description: "Subject name." },
            color: { type: "string", description: "Hex color like #4799eb (optional, defaults to #0d9488 on create)." },
            subject_id: { type: "string", description: "Required when action is 'update'." },
        },
        required: ["action", "name"],
    },
    execute: async (args, ctx) => {
        if (args.action === "create") {
            const { data, error } = await supabase
                .from("subjects")
                .insert([
                    {
                        name: args.name,
                        color: args.color || "#0d9488",
                        batch_id: ctx.role === "admin" ? ctx.batchId : null,
                    },
                ])
                .select("id, name, color")
                .single();

            if (error) return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
            return {
                ok: true,
                mutated: true,
                summary: `Created subject "${data.name}"`,
                data,
            };
        } else {
            if (!args.subject_id) {
                return { ok: false, summary: "Missing subject_id", error: "subject_id is required for update" };
            }
            const updates: any = { name: args.name };
            if (args.color) updates.color = args.color;
            const { data, error } = await supabase
                .from("subjects")
                .update(updates)
                .eq("id", args.subject_id)
                .select("id, name, color")
                .single();
            if (error) return { ok: false, summary: `Failed: ${error.message}`, error: error.message };
            return {
                ok: true,
                mutated: true,
                summary: `Updated subject "${data.name}"`,
                data,
            };
        }
    },
};

const listCrRequestsTool: AgentToolDefinition = {
    name: "list_cr_requests",
    label: "Check pending CR requests",
    category: "read",
    description:
        "[CR / Admin only] Lists pending student course-link requests (repeat/cross-cohort enrollment requests) awaiting CR approval.",
    parameters: {
        type: "object",
        properties: {},
    },
    execute: async (_args, ctx) => {
        let query = supabase
            .from("student_subject_requests")
            .select("id, student_id, subject_id, status, notes, created_at, batch_id, subjects:subject_id(id, name)")
            .eq("status", "pending")
            .order("created_at", { ascending: false });

        if (ctx.role === "admin" && ctx.batchId) {
            query = query.eq("batch_id", ctx.batchId);
        }

        const { data, error } = await query;
        if (error) return { ok: false, summary: `Failed: ${error.message}`, error: error.message };

        const studentIds = Array.from(new Set((data || []).map((r: any) => r.student_id)));
        const emailMap = new Map<string, string>();
        if (studentIds.length > 0) {
            const { data: profiles } = await supabase
                .from("student_profiles")
                .select("id, email")
                .in("id", studentIds);
            for (const p of profiles || []) emailMap.set(p.id, p.email);
        }

        const items = (data || []).map((r: any) => {
            const subj = Array.isArray(r.subjects) ? r.subjects[0] : r.subjects;
            return {
                request_id: r.id,
                student_email: emailMap.get(r.student_id) || r.student_id,
                subject_name: subj?.name || "Unknown",
                created_at: r.created_at,
            };
        });

        return {
            ok: true,
            summary: `Found ${items.length} pending CR request${items.length === 1 ? "" : "s"}`,
            data: { count: items.length, requests: items },
        };
    },
};

const resolveCrRequestTool: AgentToolDefinition = {
    name: "resolve_cr_request",
    label: "Approve or reject CR request",
    category: "admin_write",
    description:
        "[CR / Admin only] Approves or rejects a pending student subject-link request. Call list_cr_requests first to get the request_id.",
    parameters: {
        type: "object",
        properties: {
            request_id: { type: "string", description: "UUID of the student_subject_requests row." },
            decision: { type: "string", enum: ["approved", "rejected"], description: "Approve or reject." },
            notes: { type: "string", description: "Optional reason/comment (recommended when rejecting)." },
        },
        required: ["request_id", "decision"],
    },
    execute: async (args, ctx) => {
        const updatePayload: Record<string, any> = {
            status: args.decision,
            resolved_by: ctx.userId,
            resolved_at: new Date().toISOString(),
        };
        if (args.notes) updatePayload.notes = args.notes;

        const { error } = await supabase
            .from("student_subject_requests")
            .update(updatePayload)
            .eq("id", args.request_id);

        if (error) return { ok: false, summary: `Failed: ${error.message}`, error: error.message };

        return {
            ok: true,
            mutated: true,
            summary: `Marked request as ${args.decision}`,
            data: { request_id: args.request_id, status: args.decision },
        };
    },
};

// ── Dynamic Role-Based Tool Registry ───────────────────────────────────────

export function getToolsForRole(role: UserRole): AgentToolDefinition[] {
    const studentTools: AgentToolDefinition[] = [
        getUserContextTool,
        queryCalendarEventsTool,
        analyzeScheduleTool,
        listCohortsAndSubscriptionsTool,
        createPersonalEventTool,
        updatePersonalEventTool,
        deletePersonalEventTool,
        toggleEventCompletionTool,
    ];

    if (role === "admin" || role === "super_admin") {
        return [
            ...studentTools,
            createGlobalEventTool,
            bulkCreateGlobalEventsTool,
            updateGlobalEventTool,
            deleteGlobalEventTool,
            rescheduleEventsByOffsetTool,
            manageSubjectTool,
            listCrRequestsTool,
            resolveCrRequestTool,
        ];
    }

    return studentTools;
}
