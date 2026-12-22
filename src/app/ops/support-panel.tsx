"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, LifeBuoy, MessageCircle, RefreshCw, RotateCcw, Send } from "lucide-react";
import { cn, dateTime } from "./format";
import { useDocumentVisible } from "@/lib/order-access";
import { MAX_SUPPORT_MESSAGE_CHARS, type OpsSupportThreadDetail, type OpsSupportThreadDto, type SupportStatus } from "@/lib/support-core";
import { Badge, Button, Card, PageHeader, StatusPill, Tabs, Textarea, useToast } from "./ui";

type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;
type Filter = SupportStatus | "all";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "OPEN", label: "Open" },
  { id: "RESOLVED", label: "Resolved" },
  { id: "all", label: "All" },
];

/**
 * Platform support inbox. List and conversation are polled only while this tab
 * is visible, using the same `call` helper as every other ops panel so the token
 * stays in memory and never becomes part of a URL.
 */
export default function SupportPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const [filter, setFilter] = useState<Filter>("OPEN");
  const [threads, setThreads] = useState<OpsSupportThreadDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<OpsSupportThreadDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"reply" | "status" | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const visible = useDocumentVisible();
  const historyRef = useRef<HTMLDivElement>(null);
  const detailIdRef = useRef<string | null>(null);
  const loading = canAct && !loaded;

  // The first thread is shown automatically, but keeping the explicit choice in
  // state means a refresh never moves the operator to a different conversation.
  const activeId = selectedId && threads.some((thread) => thread.id === selectedId)
    ? selectedId
    : (threads[0]?.id ?? null);

  const loadList = useCallback(async () => {
    if (!canAct) return;
    try {
      const data = await call<{ ok: boolean; threads: OpsSupportThreadDto[] }>(
        `/api/ops/support?status=${filter}`,
      );
      setThreads(data.threads);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load support threads");
    } finally {
      setLoaded(true);
    }
  }, [call, canAct, filter]);

  const loadDetail = useCallback(async (id: string) => {
    if (detailIdRef.current !== id) {
      detailIdRef.current = id;
      setDetail(null);
      setDraft("");
    }
    try {
      const data = await call<{ ok: boolean; thread: OpsSupportThreadDetail }>(
        `/api/ops/support/${encodeURIComponent(id)}`,
      );
      setDetail(data.thread);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this conversation");
    }
  }, [call]);

  // Deferred to a macrotask so the loaders' setState runs in a callback, not
  // synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!canAct) return;
    const t = window.setTimeout(() => { void loadList(); }, 0);
    return () => window.clearTimeout(t);
  }, [canAct, loadList]);

  useEffect(() => {
    if (!canAct || !visible) return;
    const id = setInterval(() => { void loadList(); }, 8000);
    return () => clearInterval(id);
  }, [canAct, visible, loadList]);

  useEffect(() => {
    if (!activeId || !canAct) return;
    const t = window.setTimeout(() => { void loadDetail(activeId); }, 0);
    return () => window.clearTimeout(t);
  }, [activeId, canAct, loadDetail]);

  useEffect(() => {
    if (!activeId || !canAct || !visible) return;
    const id = setInterval(() => { void loadDetail(activeId); }, 6000);
    return () => clearInterval(id);
  }, [activeId, canAct, visible, loadDetail]);

  useEffect(() => {
    const node = historyRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [detail?.messages.length]);

  function selectThread(id: string) {
    setSelectedId(id);
    setDetail(null);
    setDraft("");
  }

  function changeFilter(next: Filter) {
    setFilter(next);
    setThreads([]);
    setSelectedId(null);
    setDetail(null);
    setDraft("");
    setLoaded(false);
  }

  async function reply(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || !activeId || busy) return;
    setBusy("reply");
    setError("");
    try {
      const data = await call<{ ok: boolean; thread: OpsSupportThreadDetail }>(
        `/api/ops/support/${encodeURIComponent(activeId)}`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) },
      );
      setDetail(data.thread);
      setDraft("");
      toast("Support reply sent", { kind: "success" });
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the reply");
    } finally {
      setBusy(null);
    }
  }

  async function changeStatus(status: SupportStatus) {
    if (!activeId || busy) return;
    setBusy("status");
    setError("");
    try {
      const data = await call<{ ok: boolean; thread: OpsSupportThreadDetail }>(
        `/api/ops/support/${encodeURIComponent(activeId)}`,
        { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) },
      );
      setDetail(data.thread);
      toast(status === "RESOLVED" ? "Thread resolved" : "Thread reopened", { kind: "success" });
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the thread");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        icon={LifeBuoy}
        eyebrow="Platform"
        title="Support inbox"
        description="Order-aware customer conversations. A customer message reopens a resolved thread."
        actions={
          <Tabs
            tabs={FILTERS}
            active={filter}
            onChange={(v) => changeFilter(v as Filter)}
            className="mb-0"
          />
        }
      />

      {!canAct ? (
        <div className="mb-4 rounded-xl border border-amber-500/25 bg-amber-500/[0.08] px-3.5 py-2.5 text-xs text-amber-200">
          Verify the owner key to read and reply to customer conversations.
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</p>
      ) : null}

      <Card className="grid min-h-[440px] gap-4 p-4 md:p-5 lg:grid-cols-[minmax(0,300px)_1fr]">
        <div className="space-y-2">
          {loading && !threads.length ? (
            <p className="flex items-center gap-2 px-1 py-6 text-xs text-stone-500">
              <RefreshCw className="size-4 animate-spin" /> Loading threads…
            </p>
          ) : !threads.length ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.03] px-3.5 py-8 text-center text-xs text-stone-500">
              {canAct ? "No conversations in this view yet." : "Waiting for owner key verification."}
            </div>
          ) : (
            threads.map((thread) => (
              <button
                key={thread.id}
                type="button"
                onClick={() => selectThread(thread.id)}
                aria-current={activeId === thread.id ? "true" : undefined}
                className={cn(
                  "w-full rounded-2xl border p-3 text-left transition-colors",
                  activeId === thread.id
                    ? "border-brand-500/40 bg-brand-500/[0.12]"
                    : "border-white/[0.07] bg-white/[0.03] hover:bg-white/[0.07]",
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-bold text-brand-200">{thread.orderCode}</span>
                  <Badge tone={thread.status === "resolved" ? "success" : "warning"}>{thread.status}</Badge>
                </span>
                <span className="mt-1.5 block truncate text-xs text-stone-300">{thread.preview}</span>
                <span className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-stone-500">
                  <span className="truncate">{thread.restaurantName}</span>
                  <span className="shrink-0">{dateTime(thread.lastMessageAt)}</span>
                </span>
              </button>
            ))
          )}
        </div>

        <div className="rounded-2xl border border-white/[0.07] bg-black/20 p-4">
          {!detail ? (
            <p className="flex h-full min-h-64 items-center justify-center text-center text-xs text-stone-500">
              {activeId ? "Loading conversation…" : "Select a conversation to read and reply."}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] pb-3">
                <div className="min-w-0">
                  <p className="font-mono text-xs font-bold text-brand-200">{detail.orderCode}</p>
                  <p className="mt-0.5 truncate text-xs text-stone-500">
                    {detail.restaurantName} · {detail.customerName} · {detail.messageCount} messages
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={busy === "status"}
                  onClick={() => void changeStatus(detail.status === "resolved" ? "OPEN" : "RESOLVED")}
                >
                  {detail.status === "resolved" ? <RotateCcw className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
                  {detail.status === "resolved" ? "Reopen" : "Resolve"}
                </Button>
              </div>

              <div ref={historyRef} className="scrollbar-thin max-h-72 space-y-3 overflow-y-auto py-4 pr-1">
                {detail.messages.map((message) => (
                  <div key={message.id} className={cn("flex", message.author === "ops" ? "justify-end" : "justify-start")}>
                    <div
                      className={cn(
                        "max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed",
                        message.author === "ops"
                          ? "bg-brand-500/20 text-stone-100 ring-1 ring-brand-500/30"
                          : "bg-white/[0.06] text-stone-300 ring-1 ring-white/10",
                      )}
                    >
                      <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-stone-500">
                        {message.author === "ops" ? "Ops" : "Customer"} · {dateTime(message.createdAt)}
                      </span>
                      <span className="whitespace-pre-wrap break-words">{message.body}</span>
                    </div>
                  </div>
                ))}
              </div>

              {detail.status === "resolved" ? (
                <div className="mb-3 flex items-center gap-2 rounded-xl bg-emerald-500/[0.08] px-3 py-2 text-[11px] text-emerald-300">
                  <StatusPill status="resolved" /> A new customer message will reopen it automatically.
                </div>
              ) : null}

              <form onSubmit={reply} className="border-t border-white/[0.08] pt-3">
                <Textarea
                  rows={3}
                  maxLength={MAX_SUPPORT_MESSAGE_CHARS}
                  value={draft}
                  onChange={(event) => { setDraft(event.target.value); setError(""); }}
                  placeholder="Reply to the customer…"
                  aria-label="Support reply"
                />
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span className="text-[10px] text-stone-500">
                    {draft.length}/{MAX_SUPPORT_MESSAGE_CHARS}
                  </span>
                  <Button type="submit" size="sm" loading={busy === "reply"} disabled={!draft.trim()}>
                    <Send className="size-3.5" /> Reply
                  </Button>
                </div>
              </form>
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
