"use client";

import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Terminal,
} from "lucide-react";
import type { ToolTraceStep } from "../lib/types";

interface ToolTraceProps {
  steps: ToolTraceStep[];
}

export function ToolTrace({ steps }: ToolTraceProps) {
  const [expanded, setExpanded] = useState(false);

  if (!steps || steps.length === 0) return null;

  const hasError = steps.some(
    (s) => s.status === "error" || s.status === "rejected"
  );
  const isRunning = steps.some((s) => s.status === "running");

  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/80 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2 text-left font-medium text-slate-700 hover:bg-slate-100/70 rounded-lg transition-colors"
      >
        <span className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-slate-500" />
          <span>
            Tool Trace ({steps.length} {steps.length === 1 ? "call" : "calls"})
          </span>
          {isRunning && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              Running
            </span>
          )}
          {!isRunning && hasError && (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
              Guardrail / Error
            </span>
          )}
          {!isRunning && !hasError && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
              OK
            </span>
          )}
        </span>
        {expanded ? (
          <ChevronDown className="h-4 w-4 text-slate-400" />
        ) : (
          <ChevronRight className="h-4 w-4 text-slate-400" />
        )}
      </button>

      {expanded && (
        <div className="divide-y divide-slate-200 border-t border-slate-200">
          {steps.map((step) => (
            <div key={step.id} className="p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-mono font-semibold text-slate-800">
                  {step.status === "running" && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" />
                  )}
                  {step.status === "success" && (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  )}
                  {step.status === "rejected" && (
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                  )}
                  {step.status === "error" && (
                    <XCircle className="h-3.5 w-3.5 text-rose-600" />
                  )}
                  <span>{step.tool}</span>
                </div>
                {typeof step.latencyMs === "number" && (
                  <span className="font-mono text-[11px] text-slate-500">
                    {step.latencyMs}ms
                  </span>
                )}
              </div>

              {step.args && Object.keys(step.args).length > 0 && (
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Args
                  </span>
                  <pre className="mt-0.5 overflow-x-auto rounded bg-slate-900 p-2 text-[11px] text-slate-100">
                    {JSON.stringify(step.args, null, 2)}
                  </pre>
                </div>
              )}

              {step.error && (
                <div className="rounded bg-rose-50 border border-rose-200 px-2.5 py-1.5 text-rose-700">
                  {step.error}
                </div>
              )}

              {step.result !== undefined && (
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Result
                  </span>
                  <pre className="mt-0.5 max-h-40 overflow-auto rounded bg-white border border-slate-200 p-2 text-[11px] text-slate-700">
                    {JSON.stringify(step.result, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
