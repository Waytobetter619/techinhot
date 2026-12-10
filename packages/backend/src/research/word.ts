import { zipSync, strToU8 } from "fflate";
import type { Evidence } from "./techin.ts";

function paragraph(text:string) {
  const safe = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  return '<w:p><w:r><w:t xml:space="preserve">'+safe+'</w:t></w:r></w:p>';
}

export function reportWord(body:string,evidence:Evidence[],version:number) {
  const lines = [...body.split(/\r?\n/),"","证据来源 · v"+version,...evidence.map((e,i)=> "["+(i+1)+"] "+[e.channel,e.at,e.title,e.reference,e.url].filter(Boolean).join(" · "))];
  return Buffer.from(zipSync({
    "[Content_Types].xml":strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels":strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml":strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+lines.map(paragraph).join("")+'<w:sectPr/></w:body></w:document>'),
  }));
}
