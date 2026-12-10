/*
 * 终端统一数据状态（Context + reducer，零新依赖）。
 * 数据频率与渲染频率分离：轮询按周期拉快照，UI 组件按需订阅。
 * 域严格：DEMO / PUBLIC_PAPER / UNAVAILABLE。
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  type ReactNode,
} from "react";
import type { TerminalSnapshot } from "../adapters/contracts";
import { createFixture } from "../adapters/fixture";
import { realAdapter } from "../adapters/real";

type ConnState = "fixture" | "connecting" | "connected" | "unreachable";

interface TerminalState {
  snapshot: TerminalSnapshot;
  conn: ConnState;
  lastFetched: number;
  stale: boolean;
  error?: string;
}

type Action =
  | { type: "SET_SNAPSHOT"; snapshot: TerminalSnapshot; conn: ConnState }
  | { type: "SET_STALE" }
  | { type: "SET_ERROR"; error: string };

function reducer(s: TerminalState, a: Action): TerminalState {
  switch (a.type) {
    case "SET_SNAPSHOT":
      return { ...s, snapshot: a.snapshot, conn: a.conn, lastFetched: Date.now(), stale: false, error: undefined };
    case "SET_STALE":
      return { ...s, stale: true };
    case "SET_ERROR":
      return { ...s, error: a.error, conn: "unreachable" };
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
  });

  useEffect(() => {
    let seq = 0;
    let mounted = true;

    const tick = async () => {
      if (!mounted) return;
      if (useReal) {
        try {
          const avail = await realAdapter.available();
          if (!avail) {
            dispatch({ type: "SET_ERROR", error: "backend unreachable" });
            return;
          }
          const snap = await realAdapter.fetchSnapshot();
          if (mounted) dispatch({ type: "SET_SNAPSHOT", snapshot: snap, conn: "connected" });
        } catch (e) {
          if (mounted) dispatch({ type: "SET_ERROR", error: String(e) });
        }
      } else {
        // fixture 模式：用 seq 驱动可复现的序列演化
        seq += 1;
        const snap = createFixture({ seed: 1337 + seq });
        if (mounted) dispatch({ type: "SET_SNAPSHOT", snapshot: snap, conn: "fixture" });
      }
    };

    tick();
    const id = window.setInterval(tick, pollMs);
    return () => {
      mounted = false;
      window.clearInterval(id);
    };
  }, [useReal, pollMs]);

  const value = useMemo(() => ({ state, useReal }), [state, useReal]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTerminal() {
  return useContext(Ctx);
}
