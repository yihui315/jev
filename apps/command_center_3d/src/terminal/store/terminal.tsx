/*
 * 终端统一数据状态（Context + reducer，零新依赖）。
 * G10 增强：
 *  - 自动重连（指数退避），失败不停止轮询。
 *  - 数据过期识别（stale）：超过 pollMs*3 未更新即标 stale。
 *  - SSE 状态订阅：/api/jev/events 推送服务端状态变更通知（非 WS）。
 *  - 断线状态明确显示（conn 状态机），恢复后重新拉快照。
 * 域严格：DEMO / PUBLIC_PAPER / UNAVAILABLE。
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import type { TerminalSnapshot } from "../adapters/contracts";
import { createFixture } from "../adapters/fixture";
import { realAdapter } from "../adapters/real";

type ConnState = "fixture" | "connecting" | "connected" | "unreachable" | "stale";

interface TerminalState {
  snapshot: TerminalSnapshot;
  conn: ConnState;
  lastFetched: number;
  stale: boolean;
  error?: string;
  sseConnected: boolean;
}

type Action =
  | { type: "SET_SNAPSHOT"; snapshot: TerminalSnapshot; conn: ConnState }
  | { type: "SET_STALE" }
  | { type: "SET_ERROR"; error: string }
  | { type: "SET_SSE"; connected: boolean };

function reducer(s: TerminalState, a: Action): TerminalState {
  switch (a.type) {
    case "SET_SNAPSHOT":
      return { ...s, snapshot: a.snapshot, conn: a.conn, lastFetched: Date.now(), stale: false, error: undefined };
    case "SET_STALE":
      return { ...s, stale: true, conn: "stale" };
    case "SET_ERROR":
      return { ...s, error: a.error, conn: "unreachable" };
    case "SET_SSE":
      return { ...s, sseConnected: a.connected };
    default:
      return s;
  }
}

const initialSnapshot = createFixture({ seed: 1337 });

const Ctx = createContext<{ state: TerminalState; useReal: boolean }>({
  state: {
    snapshot: initialSnapshot,
    conn: "fixture",
    lastFetched: 0,
    stale: false,
    sseConnected: false,
  },
  useReal: false,
});

export function TerminalProvider({
  children,
  useReal = false,
  pollMs = 1000,
}: {
  children: ReactNode;
  useReal?: boolean;
  pollMs?: number;
}) {
  const [state, dispatch] = useReducer(reducer, {
    snapshot: initialSnapshot,
    conn: "fixture",
    lastFetched: 0,
    stale: false,
    sseConnected: false,
  });

  // 轮询 + 重连 + 过期识别
  useEffect(() => {
    let seq = 0;
    let mounted = true;
    let retryDelay = 1000; // 指数退避起点
    let timer: number | undefined;
    let staleTimer: number | undefined;

    const tick = async () => {
      if (!mounted) return;
      if (useReal) {
        try {
          const avail = await realAdapter.available();
          if (!avail) {
            dispatch({ type: "SET_ERROR", error: "backend unreachable" });
            scheduleRetry();
            return;
          }
          const snap = await realAdapter.fetchSnapshot();
          if (mounted) {
            dispatch({ type: "SET_SNAPSHOT", snapshot: snap, conn: "connected" });
            retryDelay = 1000; // 成功复位退避
            // 过期识别：pollMs*3 未更新 → stale
            if (staleTimer) window.clearTimeout(staleTimer);
            staleTimer = window.setTimeout(() => {
              if (mounted) dispatch({ type: "SET_STALE" });
            }, pollMs * 3);
          }
        } catch (e) {
          if (mounted) {
            dispatch({ type: "SET_ERROR", error: String(e) });
            scheduleRetry();
          }
        }
      } else {
        seq += 1;
        const snap = createFixture({ seed: 1337 + seq });
        if (mounted) dispatch({ type: "SET_SNAPSHOT", snapshot: snap, conn: "fixture" });
      }
    };

    const scheduleRetry = () => {
      if (!mounted) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        await tick();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 8000); // 上限 8s
    };

    tick();
    const id = window.setInterval(tick, pollMs);
    return () => {
      mounted = false;
      window.clearInterval(id);
      if (timer) window.clearTimeout(timer);
      if (staleTimer) window.clearTimeout(staleTimer);
    };
  }, [useReal, pollMs]);

  // SSE 状态订阅（G10：尝试 /api/jev/events；后端冻结不支持 SSE 时优雅降级为
  // 纯 REST 轮询，明确标记 SSE BLOCKED，绝不伪造 WS/SSE LIVE）
  useEffect(() => {
    if (!useReal) return;
    let es: EventSource | null = null;
    let reconnect: number | undefined;
    let closed = false;
    let failed = false;

    const connect = () => {
      if (closed || failed) return;
      es = new EventSource("/api/jev/events");
      es.onopen = () => dispatch({ type: "SET_SSE", connected: true });
      es.onmessage = () => {
        realAdapter.fetchSnapshot().then((snap) => {
          dispatch({ type: "SET_SNAPSHOT", snapshot: snap, conn: "connected" });
        }).catch(() => {});
      };
      es.onerror = () => {
        dispatch({ type: "SET_SSE", connected: false });
        es?.close();
        es = null;
        // 后端冻结不支持 SSE（404/403）→ 停止重连，降级纯 REST
        // 网络瞬时错误则指数退避重连一次，之后放弃
        if (reconnect) {
          failed = true; // 第二次失败即放弃，明确标记 BLOCKED
          return;
        }
        reconnect = window.setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      closed = true;
      if (reconnect) window.clearTimeout(reconnect);
      es?.close();
    };
  }, [useReal]);

  const value = useMemo(() => ({ state, useReal }), [state, useReal]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTerminal() {
  return useContext(Ctx);
}
