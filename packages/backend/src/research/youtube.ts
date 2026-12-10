import { z } from "zod";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import type { ChannelResult, Evidence } from "./techin.ts";

const channel = "YouTube 字幕";

export function captionExcerpts(vtt: string, topic: string) {
  const cues: { text:string; seconds:number }[] = [];
  for (const block of vtt.replace(/\r/g,"").split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const index = lines.findIndex(l=>l.includes(" --> "));
    if (index < 0) continue;
    const time = lines[index]!.trim().split(/\s/)[0]!;
    if (!/^(?:\d+:)?\d{2}:\d{2}\.\d{3}$/.test(time)) continue;
    const text = lines.slice(index+1).join(" ").replace(/<[^>]*>/g,"").trim();
    if (!text || !text.toLocaleLowerCase().includes(topic.toLocaleLowerCase())) continue;
    const seconds = Math.floor(time.split(":").reduce((a,v)=>a*60+Number(v),0));
    cues.push({text:text.slice(0,200),seconds});
    if (cues.length === 5) break;
  }
  return cues;
}

export async function videoCaptions(topic: string, start: Date, end: Date): Promise<ChannelResult> {
  const token = process.env.YOUTUBE_CAPTIONS_ACCESS_TOKEN;
  if (!token) return {channel,status:"unavailable",evidence:[]};
  const read = async (path:string, params:Record<string,string>) => {
    const url = new URL("https://www.googleapis.com/youtube/v3/" + path);
    url.search = new URLSearchParams(params).toString();
    return requireOk(await guardedFetch(url.href,{headers:{ Authorization:"Bearer " + token },maxRedirects:0,timeoutMs:10000,maxBytes:2_000_000})).text();
  };
  const evidence: Evidence[] = [];
  let limited = false;
  try {
    const data = z.object({nextPageToken:z.string().optional(),items:z.array(z.object({id:z.object({videoId:z.string().regex(/^[\w-]{11}$/)}),snippet:z.object({publishedAt:z.string(),title:z.string()})}))}).parse(JSON.parse(
      await read("search",{part:"snippet",type:"video",q:topic,videoCaption:"closedCaption",publishedAfter:start.toISOString(),publishedBefore:end.toISOString(),order:"date",maxResults:"5"})));
    limited = !!data.nextPageToken;
    for (const video of data.items) {
      const id = video.id.videoId;
      try {
        const captions = z.object({items:z.array(z.object({id:z.string()}))}).parse(JSON.parse(await read("captions",{part:"id",videoId:id})));
        if (!captions.items.length) { limited=true; continue; }
        const vtt = await read("captions/" + encodeURIComponent(captions.items[0]!.id),{tfmt:"vtt"});
        for (const cue of captionExcerpts(vtt,topic)) evidence.push({channel,title:cue.text,at:video.snippet.publishedAt,
          reference:video.snippet.title,url:"https://www.youtube.com/watch?v=" + id + "&t=" + cue.seconds});
      } catch {limited=true;}
    }
    return {channel,status:limited?"limited":"ok",evidence};
  } catch {return {channel,status:"unavailable",evidence};}
}
