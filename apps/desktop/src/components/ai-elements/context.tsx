// AI Elements Context (registry.ai-sdk.dev/context.json) on our Base UI hover card. The cost parts
// are left out: they need `tokenlens` and model prices the app does not have. Usage is our
// `TokenUsage`, not the AI SDK's, and the limit may be unknown: then there is no ring or percentage.

import { type ComponentProps, createContext, useContext } from "react";

import type { TokenUsage } from "../../api/protocol.gen";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { compactNumber } from "../../util/format";

const ICON_RADIUS = 10;
const ICON_VIEWBOX = 24;
const ICON_CENTER = 12;
const ICON_STROKE_WIDTH = 2;

type ContextSchema = {
  usedTokens: number;
  maxTokens: number | null;
  usage?: TokenUsage;
};

const ContextContext = createContext<ContextSchema | null>(null);

const useContextValue = () => {
  const context = useContext(ContextContext);
  if (!context) throw new Error("Context components must be used within Context");
  return context;
};

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });

/** Share of the limit in use, from 0 to 1; null when the limit is unknown. */
const tokens = (count: number) => `${compactNumber(count)} ${count === 1 ? "token" : "tokens"}`;

const usedShare = ({ usedTokens, maxTokens }: ContextSchema): number | null =>
  maxTokens ? Math.min(1, usedTokens / maxTokens) : null;

export type ContextProps = ComponentProps<typeof HoverCard> & ContextSchema;

export const Context = ({ usedTokens, maxTokens, usage, ...props }: ContextProps) => (
  <ContextContext.Provider value={{ usedTokens, maxTokens, usage }}>
    <HoverCard {...props} />
  </ContextContext.Provider>
);

const ContextIcon = ({ share }: { share: number }) => {
  const circumference = 2 * Math.PI * ICON_RADIUS;
  return (
    <svg aria-hidden className="size-4" viewBox={`0 0 ${ICON_VIEWBOX} ${ICON_VIEWBOX}`}>
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.25"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeWidth={ICON_STROKE_WIDTH}
      />
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.7"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeDasharray={`${circumference} ${circumference}`}
        strokeDashoffset={circumference * (1 - share)}
        strokeLinecap="round"
        strokeWidth={ICON_STROKE_WIDTH}
        style={{ transformOrigin: "center", transform: "rotate(-90deg)" }}
      />
    </svg>
  );
};

export type ContextTriggerProps = ComponentProps<typeof Button>;

/**
 * The percentage with a ring, or only the tokens when the limit is unknown. For a caller short of
 * room the label is `data-slot="context-share"` (beside the ring, which can stand alone) or
 * `"context-tokens"` (the whole of the trigger).
 */
export const ContextTrigger = ({ className, ...props }: ContextTriggerProps) => {
  const value = useContextValue();
  const share = usedShare(value);
  const label = share === null ? tokens(value.usedTokens) : percent.format(share);
  return (
    <HoverCardTrigger
      delay={10}
      closeDelay={100}
      render={
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={share === null ? `${label} in context` : `${label} of the context used`}
          className={cn("gap-1 px-1 font-normal text-muted-foreground tabular-nums", className)}
          {...props}
        />
      }
    >
      <span data-slot={share === null ? "context-tokens" : "context-share"}>{label}</span>
      {share !== null && <ContextIcon share={share} />}
    </HoverCardTrigger>
  );
};

export type ContextContentProps = ComponentProps<typeof HoverCardContent>;

export const ContextContent = ({ className, ...props }: ContextContentProps) => (
  <HoverCardContent className={cn("w-64 gap-0 divide-y overflow-hidden p-0", className)} {...props} />
);

export type ContextContentHeaderProps = ComponentProps<"div">;

export const ContextContentHeader = ({ children, className, ...props }: ContextContentHeaderProps) => {
  const value = useContextValue();
  const share = usedShare(value);
  return (
    <div className={cn("flex w-full flex-col gap-2 p-3", className)} {...props}>
      {children ?? (
        <>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="font-medium">Context</span>
            <span className="text-muted-foreground tabular-nums">
              {value.maxTokens
                ? `${compactNumber(value.usedTokens)} / ${compactNumber(value.maxTokens)}`
                : tokens(value.usedTokens)}
            </span>
          </div>
          {share !== null && <Progress value={share * 100} aria-label="Context used" />}
        </>
      )}
    </div>
  );
};

export type ContextContentBodyProps = ComponentProps<"div">;

export const ContextContentBody = ({ children, className, ...props }: ContextContentBodyProps) => (
  <div className={cn("flex w-full flex-col gap-1 p-3", className)} {...props}>
    {children}
  </div>
);

const UsageRow = ({ label, tokens, className, ...props }: ComponentProps<"div"> & { label: string; tokens: number }) => (
  <div className={cn("flex items-center justify-between text-xs", className)} {...props}>
    <span className="text-muted-foreground">{label}</span>
    <span className="tabular-nums">{compactNumber(tokens)}</span>
  </div>
);

export type ContextUsageProps = Omit<ComponentProps<"div">, "children">;

export const ContextInputUsage = (props: ContextUsageProps) => {
  const tokens = useContextValue().usage?.input_tokens ?? 0;
  return tokens ? <UsageRow label="Input" tokens={tokens} {...props} /> : null;
};

export const ContextCacheUsage = (props: ContextUsageProps) => {
  const tokens = useContextValue().usage?.cached_input_tokens ?? 0;
  return tokens ? <UsageRow label="Cache" tokens={tokens} {...props} /> : null;
};

export const ContextOutputUsage = (props: ContextUsageProps) => {
  const tokens = useContextValue().usage?.output_tokens ?? 0;
  return tokens ? <UsageRow label="Output" tokens={tokens} {...props} /> : null;
};
