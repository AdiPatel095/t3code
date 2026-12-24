import type { EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { part, plural, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ThermometerIcon, WifiOffIcon } from "lucide-react";
import { useState } from "react";

import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../components/ui/collapsible";
import { usePrimarySettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import { formatDayAwareTimestamp } from "../timestampFormat";
import {
  coresInUse,
  feedTime,
  graphicsName,
  graphicsState,
  groupIsIdle,
  machineIsLive,
  partHeat,
  type FeedGroup,
  type FeedMachine,
  type FeedMemory,
  type Heat,
} from "./feed";
import {
  feedNumbers,
  FoundryNotice,
  Meter,
  NO_FIGURE,
  StatusWord,
  TONE_TEXT,
} from "./FoundryNotice";
import { useFoundryFeed } from "./useFoundryFeed";

const HEAT_TONE = { normal: "normal", hot: "warning", veryHot: "danger" } as const;

export function FoundryMachines({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const feed = useFoundryFeed(environmentId);
  const { reading } = feed;
  return (
    <>
      <FoundryNotice feed={feed} />
      {reading ? (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {reading.document.machines.map((machine) => (
            <MachineCard
              key={machine.id}
              machine={machine}
              memory={reading.memory}
              readAt={reading.at}
              old={feed.old}
              now={feed.now}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}

function MachineCard(props: {
  readonly machine: FeedMachine;
  readonly memory: FeedMemory;
  readonly readAt: number;
  readonly old: boolean;
  readonly now: number;
}) {
  const { machine, memory, old, now } = props;
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const live = machineIsLive(machine);
  const quiet = old || !live;
  const seenAt = live ? props.readAt : feedTime(machine.sampled_at);
  const heats = (["cpu", "mem", "gpu"] as const).map((kind) => partHeat(memory, machine, kind));
  const worst: Heat = heats.includes("veryHot")
    ? "veryHot"
    : heats.includes("hot")
      ? "hot"
      : "normal";
  const time =
    seenAt === null
      ? null
      : formatDayAwareTimestamp(new Date(seenAt).toISOString(), timestampFormat, now);
  const line = quiet
    ? time === null
      ? gt`Not connected`
      : gt`Last seen ${{ time }}`
    : machine.uptime_s == null
      ? null
      : gt({
          context: "how long a computer has been running",
        })`Up ${{ duration: formatDuration(machine.uptime_s * 1_000, m) }}`;
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-border/60 p-4">
      <div className="flex items-center gap-2.5">
        <EnvironmentMachineIcon
          kind={machine.id === "mac" ? "mac-mini" : machine.id === "linux" ? "linux" : "server"}
          className="size-4 shrink-0 text-muted-foreground"
        />
        <h2 className="min-w-0 truncate text-sm font-medium text-foreground">{machine.name}</h2>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{line}</span>
        <span className="ms-auto">
          {!live ? (
            <StatusWord
              icon={<WifiOffIcon />}
              word={gt({ context: "connection status" })`Offline`}
              tone={old ? "muted" : "warning"}
            />
          ) : old || worst === "normal" ? null : (
            <StatusWord
              icon={<ThermometerIcon />}
              word={
                worst === "veryHot"
                  ? gt`Very hot`
                  : gt({ context: "a computer part's temperature" })`Hot`
              }
              tone={HEAT_TONE[worst]}
            />
          )}
        </span>
      </div>
      {machine.error ? <p className="text-xs text-muted-foreground">{machine.error}</p> : null}
      {seenAt === null ? null : (
        <>
          <Readings machine={machine} memory={memory} quiet={quiet} />
          <Projects machine={machine} memory={memory} quiet={quiet} />
        </>
      )}
    </section>
  );
}

function Readings(props: {
  readonly machine: FeedMachine;
  readonly memory: FeedMemory;
  readonly quiet: boolean;
}) {
  const { machine, memory, quiet } = props;
  const gt = useGT();
  const format = feedNumbers();
  const { cpu, mem, gpu } = machine;
  const graphics = gpu ? graphicsState(gpu.state) : "none";
  return (
    <div className="grid grid-cols-3 gap-4">
      <Reading
        label={gt`Processor`}
        percent={cpu?.busy_pct}
        note={
          cpu
            ? gt`${{ used: format.tenths(coresInUse(cpu)) }} of ${{ total: cpu.cores }} cores`
            : ""
        }
        celsius={cpu?.temp_c}
        heat={partHeat(memory, machine, "cpu")}
        quiet={quiet}
      />
      <Reading
        label={gt`Memory`}
        percent={mem ? (mem.used_bytes / mem.total_bytes) * 100 : null}
        note={
          mem
            ? gt`${{ used: format.gigabytes(mem.used_bytes) }} of ${{ total: format.gigabytes(mem.total_bytes) }} GB`
            : ""
        }
        celsius={mem?.temp_c}
        heat={partHeat(memory, machine, "mem")}
        quiet={quiet}
      />
      {graphics === "none" ? null : (
        <Reading
          label={gt`Graphics`}
          percent={graphics === "ok" ? gpu?.busy_pct : null}
          note={
            graphics === "needs_restart"
              ? gt`Needs a restart`
              : gpu?.name
                ? graphicsName(gpu.name)
                : ""
          }
          attention={graphics === "needs_restart"}
          celsius={gpu?.temp_c}
          heat={partHeat(memory, machine, "gpu")}
          quiet={quiet}
        />
      )}
    </div>
  );
}

function Reading(props: {
  readonly label: string;
  readonly percent: number | null | undefined;
  readonly note: string;
  readonly attention?: boolean;
  readonly celsius: number | null | undefined;
  readonly heat: Heat;
  readonly quiet: boolean;
}) {
  const { quiet } = props;
  const format = feedNumbers();
  const percent =
    props.percent == null ? null : Math.round(Math.max(0, Math.min(100, props.percent)));
  return (
    <div className="flex min-w-0 flex-col gap-1 tabular-nums">
      <span className="truncate text-xs text-muted-foreground">{props.label}</span>
      <span className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className={cn("text-xl font-semibold", TONE_TEXT[quiet ? "muted" : "normal"])}>
          {percent === null ? NO_FIGURE : `${percent}%`}
        </span>
        {props.celsius == null ? null : (
          <span className={cn("text-xs", TONE_TEXT[quiet ? "muted" : HEAT_TONE[props.heat]])}>
            {format.celsius(props.celsius)}
          </span>
        )}
      </span>
      <Meter percent={percent ?? 0} faded={quiet} className="h-1.5" />
      <span
        className={cn(
          "text-xs",
          props.attention && !quiet ? "text-warning-foreground" : "text-muted-foreground",
        )}
      >
        {props.note}
      </span>
    </div>
  );
}

/** In the feed's order, so rows hold still while loads change. Idle projects fold into one row. */
function Projects(props: {
  readonly machine: FeedMachine;
  readonly memory: FeedMemory;
  readonly quiet: boolean;
}) {
  const { machine, memory, quiet } = props;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const groups = machine.groups ?? [];
  if (groups.length === 0) return null;
  const idle = groups.filter((group) => groupIsIdle(memory, machine, group));
  const count = idle.length;
  return (
    <div className="flex flex-col gap-1.5 text-xs tabular-nums">
      {groups
        .filter((group) => !idle.includes(group))
        .map((group) => (
          <ProjectRow key={group.id} group={group} muted={quiet} />
        ))}
      {count === 0 ? null : (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger className="flex items-center gap-1 text-muted-foreground hover:text-foreground">
            {gt`${plural(
              { count },
              { one: part`${{ count }} idle project`, other: part`${{ count }} idle projects` },
            )}`}
            <ChevronDownIcon className={cn("size-3.5", open && "rotate-180")} />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="flex flex-col gap-1.5 pt-1.5">
              {idle.map((group) => (
                <ProjectRow key={group.id} group={group} muted />
              ))}
            </div>
          </CollapsiblePanel>
        </Collapsible>
      )}
    </div>
  );
}

function ProjectRow({ group, muted }: { readonly group: FeedGroup; readonly muted: boolean }) {
  const gt = useGT();
  const format = feedNumbers();
  const tone = TONE_TEXT[muted ? "muted" : "normal"];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_4rem] gap-2">
      <span className={cn("truncate", tone)}>
        {group.kind === "t3"
          ? gt`T3 Code app`
          : group.kind === "other"
            ? gt`Everything else`
            : group.title}
      </span>
      <span className={cn("text-end", tone)}>
        {gt`${{ cores: format.tenths(group.cores) }} cores`}
      </span>
      <span className="text-end text-muted-foreground">{format.size(group.mem_bytes)}</span>
    </div>
  );
}
