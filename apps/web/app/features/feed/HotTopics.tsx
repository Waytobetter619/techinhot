import { Link } from "react-router";
import type { HotStripEntry } from "@aihot/contracts/site";
import { IconMinus, IconTrendDown, IconTrendUp } from "../../components/icons";
import { Icon } from "../intelligence/ui";

// As on the original list: the top three in the ranking colours at the heaviest weight.
const RANK_COLOR = ["text-[15px] font-black text-rank-1", "text-[15px] font-black text-rank-2", "text-[15px] font-black text-rank-3"];

function hrefOf(e: HotStripEntry): string {
  return e.storyPublicId ? `/story/${e.storyPublicId}` : e.itemId ? `/items/${e.itemId}` : "/hot";
}

/** Where the heat is heading, as a small arrow (a "新" mark for a story new to the ranking). */
function TrendMark({ trend }: { trend: HotStripEntry["trend"] }) {
  if (trend === "up") return <IconTrendUp size={14} strokeWidth={2.2} className="text-hot" aria-label="热度上升" />;
  if (trend === "down") return <IconTrendDown size={14} strokeWidth={2.2} className="text-ink-4" aria-label="热度回落" />;
  if (trend === "new") return <span className="rounded-full bg-accent-soft px-1.5 text-[10.5px] font-semibold leading-4 text-accent">新</span>;
  if (trend === "unknown") return null; // sources behind on collection: no comparison to show
  return <IconMinus size={14} strokeWidth={2.2} className="text-ink-4" aria-label="热度持平" />;
}

/** One ranking shared by the right rail and the compact layout. */
export function HotTopics({entries,hours}:{entries:HotStripEntry[];hours?:number}){
  return <section className="ti-card th-panel th-radar-card journey-ranking" aria-labelledby="hot-topics">
    <header className="th-panel__head">
      <h2 id="hot-topics"><Icon name="trend"/>热点榜</h2>
      <Link className="ti-link" to="/hot">{hours?hours+" 小时 · ":""}全部 →</Link>
    </header>
    <div className="journey-hot">
      {entries.length?entries.slice(0,5).map((e,i)=>
        <Link viewTransition key={hrefOf(e)+"-"+i} to={hrefOf(e)}>
          <b className={RANK_COLOR[i]}>0{i+1}</b><span className="line-clamp-2">{e.title}</span>
          <span className="num" aria-label={"热度 "+Math.round(e.heat)}>{Math.round(e.heat)}</span>
          <TrendMark trend={e.trend}/>
        </Link>):<Link to="/hot">查看热点趋势 →</Link>}
    </div>
  </section>;
}
