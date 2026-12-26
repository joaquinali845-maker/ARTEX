"use client";

import * as React from "react";

import Link from "next/link";

import {
  BoxIcon,
  ExternalLinkIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { ContainerProxyControlSection } from "@/components/proxy-route-selector";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { pickText } from "@/i18n/config";
import { useLiveTranslation } from "@/i18n/use-live-translation";
import { api } from "@/lib/api";
import type { SandboxContainerInfo, Task } from "@/lib/types";

function fmtBytes(n?: number): string {
  if (!n || n <= 0) return "0 B";
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(2)} GiB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MiB`;
  if (n >= 1 << 10) return `${(n / (1 << 10)).toFixed(1)} KiB`;
  return `${n} B`;
}

function fmtUptime(startedAt?: string): string {
  if (!startedAt) return "-";
  const ts = Date.parse(startedAt);
  if (Number.isNaN(ts)) return "-";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  return `${Math.floor(hr / 24)}d ${hr % 24}h`;
}

export function TaskSandboxControl({ task, onTaskUpdated }: { task: Task; onTaskUpdated: () => void }) {
  const { locale } = useLiveTranslation();
  const L = (zh: string, en: string, es: string) => pickText(locale, zh, en, es);

  const [open, setOpen] = React.useState(false);
  const [info, setInfo] = React.useState<SandboxContainerInfo | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState<"" | "start" | "stop" | "recreate" | "remove">("");
  const [recreateOpen, setRecreateOpen] = React.useState(false);
  const [clearWorkspace, setClearWorkspace] = React.useState(false);
  const [removeOpen, setRemoveOpen] = React.useState(false);

  const reqSeqRef = React.useRef(0);
  const taskRunning = task.status === "running" && !task.paused;

  const fetchInfo = React.useCallback(
    async (withStats: boolean, silent = false) => {
      const seq = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const res = await api.taskSandbox(task.id, withStats);
        if (seq === reqSeqRef.current) {
          setInfo(res);
        }
      } catch {
        // Ignore transient poll errors; detail popover lets user retry.
      } finally {
        if (seq === reqSeqRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [task.id],
  );

  React.useEffect(() => {
    reqSeqRef.current += 1;
    setInfo(null);
    void fetchInfo(false);
  }, [fetchInfo]);

  React.useEffect(() => {
    if (!open) return;
    void fetchInfo(true);
  }, [open, fetchInfo]);

  // Refresh when task execution state changes (starts container or triggers auto-stop).
  const prevTaskRunningRef = React.useRef(taskRunning);
  React.useEffect(() => {
    const prev = prevTaskRunningRef.current;
    prevTaskRunningRef.current = taskRunning;
    if (prev === taskRunning) return;
    void fetchInfo(open, true);
    if (prev && !taskRunning) {
      const followUp = window.setTimeout(() => void fetchInfo(open, true), 2000);
      return () => window.clearTimeout(followUp);
    }
  }, [taskRunning, open, fetchInfo]);

  // Poll while the task is running (every 2s until the container reports running,
  // then every 5s) or while the popover is open so live status stays in sync.
  const infoState = info?.state;
  React.useEffect(() => {
    if (infoState === "local") return;
    if (!taskRunning && !open) return;
    const intervalMs = taskRunning && infoState !== "running" ? 2000 : 5000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchInfo(open, true);
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [taskRunning, open, infoState, fetchInfo]);

  React.useEffect(() => {
    if (infoState === "local") return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void fetchInfo(open, true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [open, infoState, fetchInfo]);

  // Hide completely when running in local (non-Docker) mode.
  if (!info || info.state === "local") {
    return null;
  }

  const running = info.state === "running";
  const exists = info.state !== "missing";

  let stateLabel = info.state;
  if (info.state === "running") stateLabel = L("沙箱运行中", "Sandbox Running", "Sandbox en ejecución");
  else if (info.state === "created") stateLabel = L("沙箱启动中", "Sandbox Starting", "Sandbox iniciando");
  else if (info.state === "exited") stateLabel = L("沙箱已停止", "Sandbox Stopped", "Sandbox detenido");
  else if (info.state === "missing") stateLabel = L("沙箱未创建", "Sandbox Not Created", "Sandbox sin crear");
  else if (info.state === "error") stateLabel = L("沙箱异常", "Sandbox Error", "Error del sandbox");

  let dotClass = "bg-muted-foreground/50";
  if (running) dotClass = "bg-emerald-500";
  else if (info.state === "created") dotClass = "bg-amber-500";
  else if (info.state === "error") dotClass = "bg-red-500";

  const handleStart = async () => {
    setBusy("start");
    try {
      const res = await api.startTaskSandbox(task.id);
      reqSeqRef.current += 1;
      setInfo(res);
      toast.success(L("沙箱容器已启动", "Sandbox container started", "Contenedor sandbox iniciado"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const handleStop = async () => {
    if (taskRunning) {
      const ok = window.confirm(
        L(
          "当前任务仍在运行，停止容器会同时暂停该任务。确定继续吗？",
          "This task is running. Stopping its container will pause the task. Continue?",
          "Esta tarea está en ejecución. Al detener su contenedor se pausará la tarea. ¿Continuar?",
        ),
      );
      if (!ok) return;
    }
    setBusy("stop");
    try {
      const res = await api.stopTaskSandbox(task.id, taskRunning);
      reqSeqRef.current += 1;
      setInfo(res);
      toast.success(L("沙箱容器已停止（内存已释放）", "Sandbox container stopped", "Contenedor sandbox detenido"));
      if (taskRunning) onTaskUpdated();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const executeRecreate = async () => {
    const wipe = clearWorkspace;
    setRecreateOpen(false);
    setClearWorkspace(false);
    setBusy("recreate");
    try {
      const res = await api.recreateTaskSandbox(task.id, {
        pause_task: taskRunning,
        clear_workspace: wipe,
      });
      reqSeqRef.current += 1;
      setInfo(res);
      toast.success(
        wipe
          ? L(
              "沙箱容器已重建并清空工作区",
              "Sandbox recreated with clean workspace",
              "Sandbox recreado con el espacio de trabajo limpio",
            )
          : L("沙箱容器已重建（工作区文件已保留）", "Sandbox container recreated", "Contenedor sandbox recreado"),
      );
      if (taskRunning) onTaskUpdated();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const executeRemove = async () => {
    setRemoveOpen(false);
    setBusy("remove");
    try {
      await api.removeSandboxContainer("task", task.id);
      await fetchInfo(false);
      toast.success(
        L("沙箱容器已删除（工作区文件已保留）", "Sandbox container removed", "Contenedor sandbox eliminado"),
      );
      if (taskRunning) onTaskUpdated();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button size="sm" variant="outline" className="h-7 gap-1.5 px-2 text-xs">
            <BoxIcon className="size-3.5" />
            <span className={`size-1.5 rounded-full ${dotClass}`} />
            <span className="hidden sm:inline">{stateLabel}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-96 space-y-3 text-xs">
          <PopoverHeader>
            <PopoverTitle className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-1.5">
                <BoxIcon className="size-4" />
                {L("任务隔离沙箱", "Task Sandbox", "Sandbox de la tarea")}
              </span>
              <Badge variant={running ? "default" : "secondary"}>{info.state}</Badge>
            </PopoverTitle>
            <PopoverDescription className="text-xs">
              {L(
                "该任务的所有命令、脚本与浏览器均在此隔离容器内运行。",
                "All commands, scripts, and browser actions for this task run inside this isolated container.",
                "Todos los comandos, scripts y acciones del navegador de esta tarea se ejecutan dentro de este contenedor aislado.",
              )}
            </PopoverDescription>
          </PopoverHeader>

          <div className="space-y-1.5 rounded-md border bg-muted/40 p-2.5 font-mono text-[11px]">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{L("容器", "Container", "Contenedor")}</span>
              <span className="truncate">{info.short_id || "-"}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{L("镜像", "Image", "Imagen")}</span>
              <span className="truncate" title={info.image}>
                {info.image}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{L("网络", "Network", "Red")}</span>
              <span className="truncate">{info.network || "-"}</span>
            </div>
            {info.runtime ? (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{L("运行时", "Runtime", "Entorno de ejecución")}</span>
                <span>{info.runtime}</span>
              </div>
            ) : null}
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{L("活跃执行", "Active runs", "Ejecuciones activas")}</span>
              <span>{info.active_runs}</span>
            </div>
            {running ? (
              <>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{L("运行时长", "Uptime", "Tiempo activo")}</span>
                  <span>{fmtUptime(info.started_at)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">CPU</span>
                  <span>{(info.cpu_percent ?? 0).toFixed(1)}%</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{L("内存", "Memory", "Memoria")}</span>
                  <span>
                    {fmtBytes(info.mem_usage_bytes)}
                    {info.mem_limit_bytes ? ` / ${fmtBytes(info.mem_limit_bytes)}` : ""}
                  </span>
                </div>
                {info.pids_current != null ? (
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">PIDs</span>
                    <span>{info.pids_current}</span>
                  </div>
                ) : null}
              </>
            ) : null}
            {info.error ? <p className="text-destructive break-all">{info.error}</p> : null}
          </div>

          <ContainerProxyControlSection scope="task" ownerId={task.id} open={open} onSaved={onTaskUpdated} />

          <div className="flex flex-wrap items-center gap-1.5">
            {!running ? (
              <Button
                size="sm"
                variant="default"
                className="h-7 flex-1 gap-1 text-xs"
                disabled={busy !== ""}
                onClick={() => void handleStart()}
              >
                <PlayIcon className="size-3.5" />
                {busy === "start" ? L("启动中…", "Starting…", "Iniciando…") : L("启动", "Start", "Iniciar")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="h-7 flex-1 gap-1 text-xs"
                disabled={busy !== ""}
                onClick={() => void handleStop()}
              >
                <SquareIcon className="size-3.5" />
                {busy === "stop" ? L("停止中…", "Stopping…", "Deteniendo…") : L("停止", "Stop", "Detener")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs"
              disabled={busy !== ""}
              onClick={() => {
                setClearWorkspace(false);
                setRecreateOpen(true);
              }}
            >
              <RotateCcwIcon className="size-3.5" />
              {busy === "recreate" ? L("重建中…", "Recreating…", "Recreando…") : L("重建", "Recreate", "Recrear")}
            </Button>
            {exists ? (
              <Button
                size="icon-sm"
                variant="ghost"
                className="h-7 w-7 text-destructive hover:text-destructive"
                disabled={busy !== ""}
                onClick={() => setRemoveOpen(true)}
                title={L("删除容器", "Delete container", "Eliminar contenedor")}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              className="h-7 w-7"
              disabled={loading}
              onClick={() => void fetchInfo(true)}
              title={L("刷新", "Refresh", "Actualizar")}
            >
              <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>

          <div className="flex justify-end border-t pt-2">
            <Link
              href="/system/sandbox"
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {L("前往沙箱容器管理", "All Sandbox Containers", "Todos los contenedores sandbox")}
              <ExternalLinkIcon className="size-3" />
            </Link>
          </div>
        </PopoverContent>
      </Popover>

      <AlertDialog open={recreateOpen} onOpenChange={setRecreateOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {L("重建任务沙箱容器", "Recreate Task Sandbox", "Recrear el sandbox de la tarea")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {taskRunning
                ? L(
                    "重建容器会暂停当前任务并销毁旧容器，按最新镜像与资源配额重新创建启动。",
                    "Recreating will pause the running task, destroy the old container, and start a fresh one with the latest image and limits.",
                    "Al recrearlo se pausará la tarea en ejecución, se destruirá el contenedor antiguo y se iniciará uno nuevo con la imagen y los límites más recientes.",
                  )
                : L(
                    "确定销毁旧容器并按最新镜像与资源配额重新创建启动吗？",
                    "Replace this sandbox container with a fresh one using the latest image and limits?",
                    "¿Reemplazar este contenedor sandbox por uno nuevo con la imagen y los límites más recientes?",
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex items-start gap-2.5 rounded-md border bg-muted/30 p-3 text-xs">
            <Checkbox
              id="task-sandbox-recreate-wipe"
              checked={clearWorkspace}
              onCheckedChange={(v) => setClearWorkspace(Boolean(v))}
              className="mt-0.5"
            />
            <Label htmlFor="task-sandbox-recreate-wipe" className="block cursor-pointer space-y-0.5 font-normal">
              <div className="font-medium text-foreground">
                {L(
                  "同时清空工作区文件 (/workspace)",
                  "Also clear workspace files (/workspace)",
                  "Borrar también los archivos del espacio de trabajo (/workspace)",
                )}
              </div>
              <div className="text-muted-foreground">
                {L(
                  "默认保留任务工作区文件；勾选后将清空 /workspace 下所有产物与脚本。",
                  "Workspace files are preserved by default. Check to wipe /workspace.",
                  "Los archivos del espacio de trabajo se conservan por defecto. Marca la casilla para vaciar /workspace.",
                )}
              </div>
            </Label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{L("取消", "Cancel", "Cancelar")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void executeRecreate()}>
              {clearWorkspace
                ? L("清空并重建", "Wipe & Recreate", "Vaciar y recrear")
                : L("确认重建", "Recreate", "Recrear")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {L("删除任务沙箱容器", "Delete Task Sandbox", "Eliminar el sandbox de la tarea")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {taskRunning
                ? L(
                    "任务仍在运行，删除容器会同时暂停任务并移除容器（工作区文件保留，下次执行自动重建）。",
                    "This task is running. Removing the container will pause the task (workspace files are preserved).",
                    "Esta tarea está en ejecución. Al eliminar el contenedor se pausará la tarea (se conservan los archivos del espacio de trabajo).",
                  )
                : L(
                    "确定删除该任务的沙箱容器吗？宿主机工作区文件会保留，后续执行将按需重新创建。",
                    "Remove this task's sandbox container? Host workspace files will be preserved.",
                    "¿Eliminar el contenedor sandbox de esta tarea? Se conservarán los archivos del espacio de trabajo en el host.",
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{L("取消", "Cancel", "Cancelar")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void executeRemove()}
            >
              {L("确认删除", "Delete", "Eliminar")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
