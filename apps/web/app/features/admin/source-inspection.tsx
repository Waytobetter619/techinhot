import { useEffect, useState } from "react";
import { useRevalidator } from "react-router";
import { useAdminAction } from "./action";
import { Button, Card, Input } from "./ui";

interface Result {
  level?: string; status?: string; channelType?: string; feedUrl?: string; name?: string;
  note?: string; reason?: string; message?: string; config?: Record<string, unknown>;
  samples?: { title: string; url: string }[];
  research?: {title:string;url:string}[];
  derivedSources?: {title:string;url:string}[];
}

export function SourceInspection({ sourceId, useDraft }: {
  sourceId?: string;
  useDraft?: (kind: string, config: Record<string, unknown>, name?: string) => void;
}) {
  const [input, setInput] = useState("");
  const [jobId, setJobId] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const { run, busy } = useAdminAction();
  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const res = await fetch("/api/sources/jobs/" + jobId, { signal: controller.signal });
        if (!res.ok) throw new Error("无法读取任务，请检查管理员会话");
        const job = await res.json();
        if (["created", "retry", "active"].includes(job.state)) {
          timer = setTimeout(poll, 1500);
          return;
        }
        setResult(job.result ?? { message: "任务已结束，未返回结果" });
        if (job.result?.status === "rule_applied") void revalidate();
        setJobId("");
      } catch (e) {
        if (!controller.signal.aborted) { setResult({ message: String(e) }); setJobId(""); }
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, revalidate]);
  const draft = result?.config ?? (result?.feedUrl && result.channelType !== "sitemap" ? { feedUrl: result.feedUrl } : null);
  return <Card title={sourceId ? "网页列表修复" : "探测新信源"}>
    <div className="flex flex-wrap items-center gap-2">
      {!sourceId && <Input aria-label="待探测信源" value={input} onChange={e => { setInput(e.target.value); setResult(null); }}
        disabled={busy || !!jobId} placeholder="企业名称、网页地址或 公众号:名称" />}
      <Button disabled={busy || !!jobId || (!sourceId && !input.trim())} onClick={async () => {
        setResult(null);
        const task = await run<{ jobId: string }>("POST", sourceId ? "/api/sources/" + encodeURIComponent(sourceId) + "/heal" : "/api/sources/probe",
          sourceId ? {} : { input: input.trim() }, { revalidate: false });
        if (task) setJobId(task.jobId);
      }}>{sourceId ? "诊断并修复列表规则" : "探测并预览"}</Button>
    </div>
    <div aria-live="polite" className="mt-2 text-sm">
      {jobId && "等待采集任务完成…"}
      {result && <><p>{[result.level, result.note || result.reason || result.message || ({
        mapped: "渠道已识别，可填入配置后预览抓取", preview: "已读取样本", empty: "订阅暂无条目",
        rule_applied: "新规则已保存，下轮采集将使用", review: "需人工复核",
      } as Record<string,string>)[result.status ?? ""]].filter(Boolean).join(" · ")}</p>
        {result.samples?.map(s => <div key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a></div>)}
        {result.research?.map(s=><div key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a></div>)}
        {result.derivedSources?.map(s=><Button key={s.url} onClick={()=>{setInput(s.url);setResult(null);}}>继续探测{s.title}</Button>)}
        {useDraft && draft && <Button onClick={() => useDraft(result.channelType === "json_list" ? "json_list" : result.config ? "web_list" : "rss", draft, result.name)}>填入下方配置</Button>}</>}
    </div>
  </Card>;
}
