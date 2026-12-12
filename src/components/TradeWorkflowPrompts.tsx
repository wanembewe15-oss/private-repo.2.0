import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Sparkles,
} from 'lucide-react';
import {
  TRADE_WORKFLOW_PROMPTS,
  getTradeWorkflowPrompt,
  type TradeWorkflowStepId,
} from '../lib/workflowPrompts.ts';

interface TradeWorkflowPromptsProps {
  currentStep: TradeWorkflowStepId;
  onNavigateStep?: (step: TradeWorkflowStepId) => void;
  onOpenFullGuide?: () => void;
}

const COLLAPSED_STORAGE_KEY = 'vektor:trade_prompts_collapsed_v1';

export function TradeWorkflowPrompts({
  currentStep,
  onNavigateStep,
  onOpenFullGuide,
}: TradeWorkflowPromptsProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(COLLAPSED_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [expandedChecklist, setExpandedChecklist] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_STORAGE_KEY, String(collapsed));
    } catch {
      // ignore storage failure
    }
  }, [collapsed]);

  const active = getTradeWorkflowPrompt(currentStep);

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(active.copyPrompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard blocked in sandbox
    }
  };

  if (collapsed) {
    return (
      <div className="mb-2.5 flex items-center justify-between rounded-md border border-slate-800 bg-[#0F1622] px-3 py-1.5 font-mono text-[10px] text-slate-400">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="h-3 w-3 text-amber-400 shrink-0" />
          <span className="truncate">
            Trade Guide · Step {active.stepNumber}: <strong className="text-slate-200">{active.shortTitle}</strong>
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="shrink-0 rounded border border-amber-400/40 bg-[#090D16] px-2 py-0.5 text-[10px] text-amber-300 hover:border-emerald-400 cursor-pointer"
        >
          Show Trade Prompts
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label="Trade execution workflow prompts"
      className="mb-2.5 rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2.5 font-mono text-[11px] text-slate-300"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-amber-300 mr-1">
            <Sparkles className="h-3 w-3 text-red-400" />
            <span>Trade Guide</span>
          </span>
          {TRADE_WORKFLOW_PROMPTS.map((step, idx) => {
            const isCurrent = step.id === currentStep;
            return (
              <div key={step.id} className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onNavigateStep?.(step.id)}
                  className={`rounded px-2 py-0.5 text-[10px] transition-colors cursor-pointer ${
                    isCurrent
                      ? 'vektor-tricolor-btn'
                      : 'border border-slate-800 bg-[#090D16] text-slate-400 hover:border-amber-400/50 hover:text-slate-200'
                  }`}
                >
                  {step.stepNumber}. {step.shortTitle}
                </button>
                {idx < TRADE_WORKFLOW_PROMPTS.length - 1 && (
                  <ArrowRight className="h-2.5 w-2.5 text-slate-600" aria-hidden="true" />
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopyPrompt()}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#090D16] px-2 py-0.5 text-[10px] text-slate-300 hover:border-emerald-400 cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy prompt'}</span>
          </button>
          <button
            type="button"
            onClick={() => setExpandedChecklist((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#090D16] px-2 py-0.5 text-[10px] text-slate-300 hover:border-amber-400 cursor-pointer"
          >
            <span>Checklist</span>
            {expandedChecklist ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
          {onOpenFullGuide && (
            <button
              type="button"
              onClick={onOpenFullGuide}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#090D16] px-2 py-0.5 text-[10px] text-slate-300 hover:border-red-400 cursor-pointer"
            >
              <BookOpen className="h-3 w-3" />
              <span>Full Playbook</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:text-slate-300 cursor-pointer"
          >
            Hide
          </button>
        </div>
      </div>

      <div className="mt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
        <p className="text-[10px] leading-relaxed text-slate-300">
          <span className="font-bold text-amber-300">Step {active.stepNumber} ({active.title}):</span>{' '}
          {active.summaryPrompt}
        </p>
        {onNavigateStep && (
          <button
            type="button"
            onClick={() => onNavigateStep(active.nextStepId)}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-400/45 bg-gradient-to-r from-red-500/15 via-amber-400/15 to-emerald-500/15 px-2.5 py-1 text-[10px] font-semibold text-amber-200 hover:border-amber-400 cursor-pointer self-start sm:self-center"
          >
            <span>{active.nextActionLabel}</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        )}
      </div>

      {expandedChecklist && (
        <div className="mt-2 rounded border border-slate-800 bg-[#090D16] px-3 py-2 space-y-1.5">
          <div className="text-[9px] uppercase tracking-wider text-slate-500">
            Operator Checklist · {active.tabLabel}
          </div>
          <ol className="space-y-1 text-[10px] text-slate-300 list-decimal list-inside">
            {active.checklist.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
