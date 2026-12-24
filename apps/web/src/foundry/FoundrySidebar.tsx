import type { EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, Clock3Icon, WifiOffIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useSidebarMobile, useSidebarVisibility } from "../components/ui/sidebar";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { cn } from "../lib/utils";
import { AccountStatusWord, presentationOf } from "./FoundryLimits";
import { feedNumbers, NO_FIGURE, useAsOf } from "./FoundryNotice";
import {
  accountReturnsAt,
  accountStatus,
  feedTime,
  leftPercent,
  limitingWindow,
  machineIsLive,
  type FeedAccount,
  type FeedMachine,
} from "./feed";
import { useFoundryEnvironmentId, useFoundryFeed, useFoundryPhase } from "./useFoundryFeed";

type Metric = "limits" | "machines";

declare module "@tanstack/react-router" {
  interface HistoryState {
    initialUsageMetric?: Metric;
  }
}

export function FoundrySidebar() {
  const visible = useSidebarVisibility();
  const environmentId = useFoundryEnvironmentId();
  const phase = useFoundryPhase(environmentId);
  return visible && phase === "on" && environmentId ? (
    <Summary environmentId={environmentId} />
  ) : null;
}

function Summary({ environmentId }: { environmentId: EnvironmentId }) {
  const { reading, now, old, problem } = useFoundryFeed(environmentId);
  const gt = useGT();
  const asOf = useAsOf(now);
  const accounts = reading?.document.accounts ?? [];
  const machines = reading?.document.machines ?? [];
  const unavailable =
    problem === "unreadable"
      ? gt`Can’t read Foundry’s numbers`
      : problem === "silent"
        ? gt`Foundry isn’t answering`
        : problem
          ? gt`Not connected`
          : null;
  const notice =
    old && reading
      ? asOf(reading.at)
      : (unavailable ??
        (reading?.document.proxy.reachable === false
          ? gt`The account proxy isn’t answering`
          : null));
  const empty = reading || problem ? gt`No data` : gt`Loading`;
  return (
    <section
      aria-labelledby="sidebar-foundry"
      className="@container mx-(--sidebar-content-inset) flex max-h-[min(19rem,max(8.5rem,100dvh-20rem))] shrink-0 flex-col border-t border-sidebar-border py-2 text-xs text-sidebar-foreground tabular-nums [--foundry-inset:0.875rem] [--foundry-row:1.75rem] [@media(28rem<height<=40rem)]:py-1 [@media(28rem<height<=40rem)]:[--foundry-row:1.5rem] [@media(max-height:28rem)]:max-h-21 [@media(max-height:28rem)]:py-0 [@media(max-height:28rem)]:[--foundry-row:1.25rem]"
    >
      <div className="flex h-(--foundry-row) shrink-0 items-center gap-2 px-(--foundry-inset) text-sm font-medium @max-[18rem]:px-1.5 [@media(max-height:28rem)]:sr-only">
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name */}
        <span id="sidebar-foundry">Foundry</span>
        {notice ? (
          <span
            className="truncate font-normal text-warning-foreground"
            aria-label={unavailable ?? notice}
          >
            {notice}
          </span>
        ) : null}
      </div>
      <SummaryGroup metric="limits" label={gt`Limits`} columns={[gt`Window`, gt`Left`, gt`Resets`]}>
        {accounts.length === 0
          ? empty
          : accounts.map((account) => (
              <Account
                key={account.id}
                account={account}
                accounts={accounts}
                now={Math.floor(now / 60_000) * 60_000}
                old={old || reading?.document.proxy.reachable === false}
              />
            ))}
      </SummaryGroup>
      <SummaryGroup metric="machines" label={gt`Machines`} columns={[gt`CPU`, gt`RAM`, gt`Temp`]}>
        {machines.length === 0
          ? empty
          : machines.map((machine) => <Machine key={machine.id} machine={machine} old={old} />)}
      </SummaryGroup>
    </section>
  );
}

const row =
  "grid h-(--foundry-row) w-full grid-cols-[minmax(0,1fr)_16%_13%_20%] items-center gap-x-2 px-(--foundry-inset) text-end whitespace-nowrap @max-[18rem]:grid-cols-[minmax(0,1fr)_1.875rem_2rem_2.875rem] @max-[18rem]:gap-x-0.5 @max-[18rem]:px-1.5 @max-[18rem]:text-2xs";

function useOpenUsage(metric: Metric) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/usage", state: { initialUsageMetric: metric } });
  };
}

function SummaryRow({
  metric,
  label,
  children,
  className,
}: {
  metric: Metric;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const open = useOpenUsage(metric);
  return (
    <SharedTooltipTrigger
      side="right"
      label={label}
      render={
        <button
          type="button"
          onClick={open}
          className={cn(
            row,
            "cursor-pointer rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            className,
          )}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

function SummaryGroup(props: {
  metric: Metric;
  label: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  const open = useOpenUsage(props.metric);
  return (
    <div className="flex min-h-[calc(2*var(--foundry-row))] flex-col last:mt-2.5 [@media(28rem<height<=40rem)]:last:mt-1 [@media(max-height:28rem)]:last:mt-0">
      <button
        type="button"
        onClick={open}
        aria-label={props.label}
        className={cn(
          row,
          "shrink-0 cursor-pointer rounded-md text-2xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        )}
      >
        <span className="flex min-w-0 items-center gap-1 text-xs font-medium text-sidebar-foreground @max-[18rem]:text-2xs">
          <span className="truncate">{props.label}</span>
          <ChevronRightIcon aria-hidden className="size-3 shrink-0 @max-[14rem]:hidden" />
        </span>
        {props.columns.map((label, index) => (
          <span key={label} className="truncate">
            {index === 0 && props.metric === "limits" ? (
              <>
                <Clock3Icon aria-hidden className="ms-auto hidden size-3 @max-[18rem]:block" />
                <span className="@max-[18rem]:sr-only">{label}</span>
              </>
            ) : (
              label
            )}
          </span>
        ))}
      </button>
      <div className="min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:none]">
        {typeof props.children === "string" ? (
          <span className="flex h-(--foundry-row) items-center px-(--foundry-inset) text-sidebar-muted-foreground @max-[18rem]:px-1.5">
            {props.children}
          </span>
        ) : (
          props.children
        )}
      </div>
    </div>
  );
}

function Account({
  account,
  accounts,
  now,
  old,
}: {
  account: FeedAccount;
  accounts: readonly FeedAccount[];
  now: number;
  old: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const presentation = presentationOf(account.provider);
  const provider = presentation?.label ?? account.provider;
  const peers = accounts.filter((peer) => peer.provider === account.provider);
  const duplicate = peers.filter((peer) => peer.short === account.short).length > 1;
  const suffix = duplicate || !account.short ? `#${peers.indexOf(account) + 1}` : account.short;
  const multiple = peers.length > 1;
  const locale = useFormattingLocale();
  const status = accountStatus(account, now);
  const stale = old || account.usage_error != null;
  const limit = limitingWindow(account, now);
  const seconds = limit?.duration_s ?? 0;
  const days = seconds % 86400 === 0;
  const windowLabel =
    seconds > 0 && seconds % 3600 === 0
      ? new Intl.NumberFormat(locale, {
          style: "unit",
          unit: days ? "day" : "hour",
          unitDisplay: "narrow",
        }).format(seconds / (days ? 86400 : 3600))
      : (limit?.label ?? NO_FIGURE);
  const remaining = limit ? leftPercent(limit) : null;
  const reset =
    status === "limited"
      ? (accountReturnsAt(account) ?? (remaining === 0 ? feedTime(limit?.resets_at) : null))
      : feedTime(limit?.resets_at);
  const duration = reset && reset > now ? formatDuration(reset - now, m) : NO_FIGURE;
  return (
    <SummaryRow
      metric="limits"
      label={[provider, account.short, limit?.label].filter(Boolean).join(" · ")}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-start @max-[14rem]:gap-0.5">
        {presentation ? (
          <ProviderInstanceIcon
            driverKind={presentation.driverKind}
            displayName={provider}
            size="compact"
            className={cn(!multiple && "@max-[18rem]:hidden")}
          />
        ) : null}
        <span className={cn("truncate", !stale && "text-sidebar-foreground")}>
          <span className={cn(multiple && "@max-[21rem]:sr-only")}>
            {provider}
            {multiple ? " · " : null}
          </span>
          {multiple ? suffix : null}
        </span>
        {account.usage_error != null ? (
          <Clock3Icon aria-label={gt`May be stale`} className="size-3 shrink-0" />
        ) : null}
      </span>
      {status === "ready" ? (
        <>
          <span className="truncate">{windowLabel}</span>
          <span
            className={cn(
              "font-medium",
              !stale &&
                (remaining === 0
                  ? "text-destructive-foreground"
                  : remaining !== null && remaining <= 10
                    ? "text-warning-foreground"
                    : "text-sidebar-foreground"),
            )}
          >
            {remaining === null ? NO_FIGURE : `${remaining}%`}
            <span className="sr-only"> {gt`Left`}</span>
          </span>
          <span className="truncate">
            <span className="sr-only">{gt`Resets`} </span>
            {duration}
          </span>
        </>
      ) : (
        <>
          <span className={cn("col-span-3 truncate", status === "limited" && "col-span-2")}>
            <AccountStatusWord account={account} now={now} old={stale} />
          </span>
          {status === "limited" ? (
            <span className="truncate">
              <span className="sr-only">{gt`Resets`} </span>
              {duration}
            </span>
          ) : null}
        </>
      )}
    </SummaryRow>
  );
}

function Machine({ machine, old }: { machine: FeedMachine; old: boolean }) {
  const gt = useGT();
  const { cpu, mem } = machine;
  const live = machineIsLive(machine);
  const stale = old || machine.status === "stale";
  const status = stale ? gt`May be stale` : live ? gt`Connected` : gt`Offline`;
  const temperature =
    cpu?.temp_c ?? mem?.temp_c ?? (machine.gpu?.state === "ok" ? machine.gpu.temp_c : null);
  const temperatureLabel = cpu?.temp_c != null ? gt`CPU` : mem?.temp_c != null ? gt`RAM` : gt`GPU`;
  const degrees = temperature == null ? null : feedNumbers().celsius(temperature);
  return (
    <SummaryRow
      metric="machines"
      label={[machine.name, status, degrees ? `${temperatureLabel} ${degrees}` : null]
        .filter(Boolean)
        .join(" · ")}
      className={cn(live && !stale && "text-sidebar-foreground")}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-start @max-[14rem]:gap-0.5">
        <span className="flex w-3.5 shrink-0 justify-center">
          {stale ? (
            <Clock3Icon aria-label={status} className="size-3 text-warning-foreground" />
          ) : live ? (
            <span role="img" aria-label={status} className="size-1.5 rounded-full bg-success" />
          ) : (
            <WifiOffIcon aria-label={status} className="size-3" />
          )}
        </span>
        <span className="truncate">{machine.name}</span>
      </span>
      {!live && machine.status !== "stale" ? (
        <span className="col-span-3">{gt`Offline`}</span>
      ) : (
        <>
          <span>
            <span className="sr-only">{gt`CPU`} </span>
            {cpu ? `${Math.round(cpu.busy_pct)}%` : NO_FIGURE}
          </span>
          <span>
            <span className="sr-only">{gt`RAM`} </span>
            {mem && mem.total_bytes > 0
              ? `${Math.round((100 * mem.used_bytes) / mem.total_bytes)}%`
              : NO_FIGURE}
          </span>
          <span>
            <span className="sr-only">{degrees ? temperatureLabel : gt`Temp`} </span>
            {degrees ?? NO_FIGURE}
          </span>
        </>
      )}
    </SummaryRow>
  );
}
