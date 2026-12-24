import { ProviderDriverKind, type EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  CircleAlertIcon,
  CircleHelpIcon,
  CircleMinusIcon,
  CirclePauseIcon,
  UserRoundXIcon,
} from "lucide-react";
import { Fragment } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { PROVIDER_PRESENTATION } from "../components/usage/usageProviders";
import { usePrimarySettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import { formatUpcomingTimestamp } from "../timestampFormat";
import {
  accountReturnsAt,
  accountStatus,
  feedTime,
  leftPercent,
  limitedNames,
  modelName,
  modelsHeld,
  orderedWindows,
  windowHasReset,
  type FeedAccount,
  type FeedWindow,
} from "./feed";
import { FoundryNotice, Meter, NO_FIGURE, StatusWord, TONE_TEXT, useAsOf } from "./FoundryNotice";
import { useFoundryFeed } from "./useFoundryFeed";

const MINUTE = 60_000;

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const presentationOf = (provider: string) =>
  Object.entries(PROVIDER_PRESENTATION).find(([kind]) => kind === provider)?.[1];

/** Foundry's account limits, one card per provider in the feed's order. */
export function FoundryLimits({ environmentId }: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const feed = useFoundryFeed(environmentId);
  const document = feed.reading?.document;
  const accounts = document?.accounts ?? [];
  // Limits and countdowns move by the minute.
  const now = Math.floor(feed.now / MINUTE) * MINUTE;
  return (
    <>
      <FoundryNotice
        feed={feed}
        warning={
          document?.proxy.reachable === false
            ? {
                title: gt`The account proxy isn’t answering`,
                detail: gt`Chats that use these accounts may fail.`,
              }
            : null
        }
      />
      {document && accounts.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">{gt`No data`}</p>
      ) : null}
      {[...new Set(accounts.map(({ provider }) => provider))].map((provider) => (
        <ProviderAccounts
          key={provider}
          provider={provider}
          accounts={accounts.filter((account) => account.provider === provider)}
          now={now}
          old={feed.old}
        />
      ))}
    </>
  );
}

function ProviderAccounts(props: {
  readonly provider: string;
  readonly accounts: readonly FeedAccount[];
  readonly now: number;
  readonly old: boolean;
}) {
  const presentation = presentationOf(props.provider);
  const label = presentation?.label ?? capitalized(props.provider);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ProviderInstanceIcon
          driverKind={presentation?.driverKind ?? ProviderDriverKind.make(props.provider)}
          displayName={label}
          indicatorBackground="var(--background)"
          className="size-5"
          iconClassName="size-4 text-foreground/80"
        />
        {label}
      </h2>
      <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
        {props.accounts.map((account) => (
          <AccountRow
            key={account.id}
            account={account}
            color={presentation?.color}
            now={props.now}
            old={props.old}
          />
        ))}
      </ul>
    </section>
  );
}

function AccountRow(props: {
  readonly account: FeedAccount;
  readonly color: string | undefined;
  readonly now: number;
  readonly old: boolean;
}) {
  const { account, now, old } = props;
  const gt = useGT();
  const asOf = useAsOf(now);
  const returnText = useReturnText(now, old);
  const status = accountStatus(account, now);
  const usable = status === "ready" || status === "partial" || status === "unknown";
  const limits = orderedWindows(account);
  const returnsAt = status === "limited" ? accountReturnsAt(account) : null;
  // The proxy decides when a used-up account is back. Its limits usually say the same.
  const extraReturn =
    returnsAt !== null &&
    !limits.some((limit) => Math.abs((feedTime(limit.resets_at) ?? 0) - returnsAt) < MINUTE);
  const checkedAt =
    account.usage_error != null && limits.length > 0 ? feedTime(account.usage_checked_at) : null;
  return (
    <li className="grid gap-x-6 gap-y-3 p-4 md:grid-cols-[12rem_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-row flex-wrap items-baseline gap-x-2 gap-y-1 md:flex-col">
        <span className="flex max-w-full items-baseline gap-2">
          <span
            className={cn(
              "truncate text-sm font-medium",
              TONE_TEXT[usable && !old ? "normal" : "muted"],
            )}
          >
            {account.short}
          </span>
          {account.plan ? (
            <span className="text-xs text-muted-foreground">{capitalized(account.plan)}</span>
          ) : null}
        </span>
        <AccountStatusWord account={account} now={now} old={old} />
        {extraReturn ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {returnText(returnsAt)}
          </span>
        ) : null}
        {checkedAt === null ? null : (
          <span className="text-xs text-muted-foreground tabular-nums">{asOf(checkedAt)}</span>
        )}
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-xs tabular-nums lg:grid-cols-[5rem_minmax(0,1fr)_4.5rem_17rem] lg:gap-y-2.5">
        {limits.map((limit) => (
          <Limit
            key={limit.id}
            limit={limit}
            color={props.color}
            now={now}
            old={old}
            faded={old || !usable}
            returns={returnText(feedTime(limit.resets_at))}
          />
        ))}
        {modelsHeld(account, now).map(({ model, back_at }) => (
          <Fragment key={model}>
            <span className="text-muted-foreground lg:col-span-3">{modelName(model)}</span>
            <span className="col-span-2 text-end text-muted-foreground lg:col-span-1">
              {returnText(feedTime(back_at))}
            </span>
          </Fragment>
        ))}
        {limits.length === 0 ? (
          <span className="col-span-full text-muted-foreground">{gt`No limits reported`}</span>
        ) : null}
      </div>
    </li>
  );
}

function Limit(props: {
  readonly limit: FeedWindow;
  readonly color: string | undefined;
  readonly now: number;
  readonly old: boolean;
  readonly faded: boolean;
  readonly returns: string | null;
}) {
  const { limit } = props;
  const gt = useGT();
  // After a reset nothing is known until the next check.
  const remaining = windowHasReset(limit, props.now) ? null : leftPercent(limit);
  const tone =
    remaining === null || props.old
      ? "muted"
      : remaining === 0
        ? "danger"
        : remaining <= 10
          ? "warning"
          : "normal";
  return (
    <>
      <span className="text-muted-foreground">
        {/* The provider's own row already names the period and Gemini. */}
        {capitalized(limit.label.replace(/^(7-day|Gemini) (?=.)/, ""))}
      </span>
      <Meter
        percent={remaining ?? 0}
        color={props.color}
        faded={props.faded}
        className="h-2 min-w-12"
      />
      <span className={cn("text-end font-medium", TONE_TEXT[tone])}>
        {remaining === null ? NO_FIGURE : gt`${{ remaining }}% left`}
      </span>
      <span className="col-span-full mb-1.5 text-muted-foreground last:mb-0 lg:col-span-1 lg:mb-0 lg:text-end">
        {props.returns}
      </span>
    </>
  );
}

const STATUS_LOOK = {
  off: { icon: <CircleMinusIcon />, tone: "muted" },
  signIn: { icon: <UserRoundXIcon />, tone: "warning" },
  paused: { icon: <CirclePauseIcon />, tone: "muted" },
  limited: { icon: <CircleAlertIcon />, tone: "warning" },
  partial: { icon: <CircleAlertIcon />, tone: "warning" },
  unknown: { icon: <CircleHelpIcon />, tone: "muted" },
} as const;

/** The one word that says why an account can't be used as usual; nothing when it can. */
export function AccountStatusWord(props: {
  readonly account: FeedAccount;
  readonly now: number;
  readonly old: boolean;
}) {
  const gt = useGT();
  const status = accountStatus(props.account, props.now);
  if (status === "ready") return null;
  const names = status === "partial" ? limitedNames(props.account, props.now) : [];
  const count = names.length;
  const words = {
    off: gt({ context: "environment is switched off" })`Off`,
    signIn: gt`Sign-in needed`,
    paused: gt({ context: "workflow run status" })`Paused`,
    limited: gt({ context: "thread status, usage limit reached" })`Limited`,
    unknown: gt`No data`,
    partial:
      count === 1
        ? gt`${{ model: names[0] ?? "" }} limited`
        : gt`${plural(
            { count },
            { one: part`${{ count }} model limited`, other: part`${{ count }} models limited` },
          )}`,
  };
  const { icon, tone } = STATUS_LOOK[status];
  return <StatusWord icon={icon} word={words[status]} tone={props.old ? "muted" : tone} />;
}

/** When something returns. Old numbers keep the time but not a countdown that still runs. */
function useReturnText(now: number, old: boolean) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (at: number | null): string | null => {
    if (at === null) return null;
    if (at <= now) return gt`Waiting for new numbers`;
    const time = formatUpcomingTimestamp(
      new Date(at).toISOString(),
      timestampFormat,
      now,
      undefined,
      m,
    );
    return old
      ? gt`Resets ${{ time }}`
      : gt`Resets ${{ time }}, in ${{ duration: formatDuration(at - now, m) }}`;
  };
}
