import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Spinner } from "../components/ui/spinner";
import { usePrimarySettings } from "../hooks/useSettings";
import { getFormattingLocale } from "../i18n/runtime";
import { cn } from "../lib/utils";
import { formatDayAwareTimestamp } from "../timestampFormat";
import type { FeedState } from "./feedStore";

/** Stands where a number is missing. */
export const NO_FIGURE = "–";

export type Tone = "normal" | "muted" | "warning" | "danger";
export const TONE_TEXT = {
  normal: "text-foreground",
  muted: "text-muted-foreground",
  warning: "text-warning-foreground",
  danger: "text-destructive-foreground",
} as const satisfies Record<Tone, string>;

/** Repeats the number beside it, so screen readers skip it. */
export function Meter(props: {
  readonly percent: number;
  readonly color?: string | undefined;
  readonly faded: boolean;
  readonly className: string;
}) {
  return (
    <div aria-hidden className={cn("overflow-hidden rounded-full bg-muted", props.className)}>
      <div
        className={cn("h-full rounded-full", props.faded && "opacity-35")}
        style={{
          width: `${Math.max(0, Math.min(100, props.percent))}%`,
          backgroundColor: props.color ?? "var(--foreground)",
        }}
      />
    </div>
  );
}

export function useAsOf(now: number) {
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (at: number) =>
    gt`As of ${{ time: formatDayAwareTimestamp(new Date(at).toISOString(), timestampFormat, now) }}`;
}

/** What is wrong with the numbers, how old they are, and a spinner until the first ones arrive. */
export function FoundryNotice(props: {
  readonly feed: FeedState;
  readonly warning?: { readonly title: string; readonly detail: string } | null;
}) {
  const { reading, old, problem, now } = props.feed;
  const gt = useGT();
  const asOf = useAsOf(now);
  const notice =
    problem === null
      ? props.warning
      : problem === "silent"
        ? { title: gt`Foundry isn’t answering`, detail: gt`Check that it’s running on the Mac.` }
        : problem === "unreadable"
          ? { title: gt`Can’t read Foundry’s numbers`, detail: "" }
          : { title: gt`Not connected`, detail: "" };
  return (
    <>
      {notice ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>{notice.title}</AlertTitle>
          {notice.detail ? <AlertDescription>{notice.detail}</AlertDescription> : null}
        </Alert>
      ) : null}
      {reading === null && !notice ? (
        <div className="flex justify-center py-12">
          <Spinner size="lg" tone="muted" />
        </div>
      ) : null}
      {reading !== null && old ? (
        <p className="text-xs text-muted-foreground tabular-nums">{asOf(reading.at)}</p>
      ) : null}
    </>
  );
}

export function StatusWord(props: {
  readonly icon: ReactNode;
  readonly word: string;
  readonly tone: Tone;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs font-medium [&_svg]:size-3.5",
        TONE_TEXT[props.tone],
      )}
    >
      {props.icon}
      {props.word}
    </span>
  );
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** Numbers in the app's language. */
export function feedNumbers() {
  const locale = getFormattingLocale();
  const tenths = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  return {
    tenths: (value: number) => tenths.format(value),
    gigabytes: (bytes: number) => tenths.format(bytes / GB),
    size: (bytes: number) =>
      bytes < GB ? `${whole.format(bytes / MB)} MB` : `${tenths.format(bytes / GB)} GB`,
    celsius: (value: number) => `${whole.format(value)}\u00a0°C`,
  };
}
