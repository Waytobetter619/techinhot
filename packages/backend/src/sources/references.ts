import { z } from "zod";

// Derived links are leads, not independent observations or permission to fetch a repository.
const paper = z.string().regex(/^\d{4}\.\d{4,5}$/);
const repo = z.string().max(140).regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]+$/i)
  .refine(s => !/\/\.{1,2}$/.test(s) && !/^(orgs|users|topics|features|marketplace|settings|search|collections|sponsors|login|apps|events|about|site|enterprise|explore)\//i.test(s));
export const latentSchema = z.object({
  section: z.enum(["news", "podcast", "article"]),
  papers: z.array(paper).max(100), repositories: z.array(repo).max(100),
});
export const alphaSchema = z.object({
  id: paper, rank: z.number().int().min(1).max(201), observedAt: z.iso.datetime({offset:true}),
  repository: repo.nullable(), codeStatus: z.enum(["unchecked", "found", "none", "unavailable"]),
}).refine(x => (x.codeStatus === "found") === (x.repository !== null));

export function latentReferences(url: string, title: string, guid: string, categories: string[], html: string) {
  const page = URL.parse(url);
  if (!page || !/^https?:$/.test(page.protocol) || !/^(www\.)?latent\.space$/i.test(page.hostname)) return;
  const section = /^\/p\/ainews-/i.test(page.pathname) || /^\[ainews\]/i.test(title) || categories.some(c=>/^ainews:/i.test(c))
    ? "news" : guid.includes(":pod_ep_") || categories.some(c=>/^podcast\b/i.test(c)) ? "podcast" : "article";
  return {section,...citationLinks(html)};
}

export function citationLinks(html:string){
  const papers = new Set<string>(), repositories = new Set<string>();
  for (const match of html.matchAll(/(?:^|[\s>"'(])(?:https?:\/\/)?(?:www\.)?(?:arxiv\.org\/(?:abs|pdf)|alphaxiv\.org\/(?:abs|overview))\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?(?=$|[?#/<\s"'),;]|\.(?!\w))/gi)) {
    papers.add(match[1]!);
    if (papers.size===100) break;
  }
  for (const match of html.matchAll(/(?:^|[\s>"'(])(?:https?:\/\/)?(?:www\.)?github\.com\/([\w-]+\/[\w.-]+)(?=$|[?#/<\s"'),;])/gi)) {
    const value = match[1]!.toLowerCase().replace(/\.+$/, "").replace(/\.git$/, "");
    if (repo.safeParse(value).success) repositories.add(value);
    if (repositories.size===100) break;
  }
  return {papers:[...papers], repositories:[...repositories]};
}

export function rssCitations(text:string){
  if(!/arxiv\.org|github\.com/i.test(text))return {};
  const refs=citationLinks(text);
  return refs.papers.length||refs.repositories.length?{citations:refs}:{};
}
