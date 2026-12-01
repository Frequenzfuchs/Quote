import { useEffect, useRef, useState } from "react";
import { firstLine, htmlToPlain, newId, sanitizeHtml } from "@ava/core";
import { useI18n } from "../i18n";
import { Icon } from "./Icon";

interface Props {
  html: string;
  readOnly: boolean;
  stripPaste: boolean;
  onChange: (html: string) => void;
  onFirstLine?: (text: string) => void;
}

/** Wraps plain text at 55 characters like the GAEB 90 export. */
function gaeb90Wrap(text: string): string {
  return text
    .split("\n")
    .flatMap((line) => {
      const out: string[] = [];
      let cur = "";
      for (const w of line.split(" ")) {
        if ((cur + (cur ? " " : "") + w).length > 55) {
          if (cur) out.push(cur);
          cur = w;
          while (cur.length > 55) {
            out.push(cur.slice(0, 55));
            cur = cur.slice(55);
          }
        } else cur = cur ? `${cur} ${w}` : w;
      }
      out.push(cur);
      return out;
    })
    .join("\n");
}

async function compressImage(file: File, original: boolean): Promise<string> {
  const dataUrl = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = rej;
    r.readAsDataURL(file);
  });
  if (original) return dataUrl;
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = dataUrl;
  });
  const max = 1200;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.82);
}

export function LongTextEditor({ html, readOnly, stripPaste, onChange, onFirstLine }: Props) {
  const { t, lang } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [gaeb, setGaeb] = useState(false);
  const [spell, setSpell] = useState(false);
  const lastEmitted = useRef(html);

  // Only replace the DOM when the value changed from outside (selection change, undo).
  useEffect(() => {
    if (ref.current && html !== lastEmitted.current) {
      ref.current.innerHTML = html;
      lastEmitted.current = html;
    }
  }, [html]);
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = html;
    lastEmitted.current = html;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const emit = () => {
    if (!ref.current) return;
    const clean = sanitizeHtml(ref.current.innerHTML);
    lastEmitted.current = clean;
    onChange(clean);
  };

  const exec = (cmd: string) => {
    document.execCommand(cmd);
    ref.current?.focus();
    emit();
  };

  const insertBidderText = () => {
    const id = `bt${newId().slice(-6)}`;
    document.execCommand("insertHTML", false, `<span class="bt" data-bt="${id}">.........</span>&nbsp;`);
    emit();
  };

  return (
    <div className="lt-editor">
      <div className="lt-toolbar">
        <button title={t("editor.bold")} disabled={readOnly} onMouseDown={(e) => { e.preventDefault(); exec("bold"); }}><b>B</b></button>
        <button title={t("editor.italic")} disabled={readOnly} onMouseDown={(e) => { e.preventDefault(); exec("italic"); }}><i>I</i></button>
        <button title={t("editor.underline")} disabled={readOnly} onMouseDown={(e) => { e.preventDefault(); exec("underline"); }}><u>U</u></button>
        <span className="sep" />
        <button title={t("editor.bidderText")} disabled={readOnly} onMouseDown={(e) => { e.preventDefault(); insertBidderText(); }}>[…]</button>
        {onFirstLine && <button title={t("editor.firstLine")} disabled={readOnly} onClick={() => onFirstLine(firstLine(ref.current?.innerHTML ?? html))}><Icon name="firstline" size={14} /></button>}
        <button title={t("editor.clearFormat")} disabled={readOnly} onClick={() => { if (ref.current) { ref.current.innerHTML = sanitizeHtml(ref.current.innerHTML, false); emit(); } }}><Icon name="clear" size={14} /></button>
        <span className="sep" />
        <button className={spell ? "on" : ""} title={t("editor.spellcheck")} onClick={() => setSpell(!spell)}>abc✓</button>
        <button className={gaeb ? "on" : ""} title={t("editor.gaebPreview")} onClick={() => setGaeb(!gaeb)}>G90</button>
      </div>
      {gaeb ? (
        <pre className="lt-gaeb">{gaeb90Wrap(htmlToPlain(html))}</pre>
      ) : (
        <div
          ref={ref}
          className="lt-area"
          lang={lang}
          spellCheck={spell}
          contentEditable={!readOnly}
          suppressContentEditableWarning
          onInput={emit}
          onPaste={(e) => {
            e.preventDefault();
            const h = e.clipboardData.getData("text/html");
            const txt = e.clipboardData.getData("text/plain");
            const ins = h ? sanitizeHtml(h, !stripPaste) : txt.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
            document.execCommand("insertHTML", false, ins);
            emit();
          }}
          onDrop={async (e) => {
            const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
            if (!files.length || readOnly) return;
            e.preventDefault();
            for (const f of files) {
              const src = await compressImage(f, e.shiftKey);
              document.execCommand("insertHTML", false, `<img src="${src}">`);
            }
            emit();
          }}
        />
      )}
      <div className="hint">{t("editor.imageHint")}</div>
    </div>
  );
}
