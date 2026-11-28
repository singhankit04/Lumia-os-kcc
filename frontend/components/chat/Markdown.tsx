"use client";

import clsx from "clsx";
import { Check, Copy } from "lucide-react";
import { memo, useState, type ComponentProps } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

function CodeBlock({ children, className }: ComponentProps<"code">) {
  const [copied, setCopied] = useState(false);
  const lang = /language-(\w+)/.exec(className ?? "")?.[1];
  const text = String(children ?? "").replace(/\n$/, "");
  return (
    <div className="group/code relative my-3 overflow-hidden rounded-[14px] bg-[var(--glass-control)] shadow-[inset_0_0_0_.5px_var(--edge)]">
      <div className="flex h-7 items-center justify-between px-3 text-[11.5px] text-fg-2">
        <span>{lang ?? "text"}</span>
        <button
          aria-label="Copy code"
          onClick={() => {
            void navigator.clipboard?.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          className="flex items-center gap-1 opacity-0 transition-opacity group-hover/code:opacity-100 focus-visible:opacity-100"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 pb-3 font-mono text-[12.5px] leading-relaxed">
        <code>{text}</code>
      </pre>
    </div>
  );
}

/** Markdown for chat and documents. Tables, task lists and code via GFM. */
export const Markdown = memo(function Markdown({ children, size = "md" }: { children: string; size?: "md" | "lg" | "doc" }) {
  return (
    <div data-size={size} className={clsx("md", size === "lg" ? "text-[19px] leading-[1.6]" : size === "doc" ? "text-[16.5px] leading-[1.75]" : "text-[15px] leading-[1.65]", "[overflow-wrap:anywhere][&_a]:underline [&_a]:decoration-[var(--fg-3)] [&_a]:underline-offset-[3px] hover:[&_a]:decoration-[var(--fg)] [&_blockquote]:my-3 [&_blockquote]:rounded-r-lg [&_blockquote]:bg-[var(--glass-control)] [&_blockquote]:px-3 [&_blockquote]:py-1 [&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-[20px] [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-[15px] [&_h3]:font-semibold [&_hr]:my-4 [&_hr]:border-[var(--edge)] [&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_table]:my-3 [&_table]:w-full [&_table]:text-[13.5px] [&_td]:border-b [&_td]:border-[var(--edge)] [&_td]:px-2 [&_td]:py-1.5 [&_th]:border-b [&_th]:border-[var(--edge)] [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0")}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children: c, ...rest }) {
            const inline = !className && !String(c).includes("\n");
            if (inline) {
              return (
                <code className="rounded-md bg-[var(--glass-control)] px-1.5 py-0.5 font-mono text-[0.88em]" {...rest}>
                  {c}
                </code>
              );
            }
            return <CodeBlock className={className}>{c}</CodeBlock>;
          },
          pre: ({ children: c }) => <>{c}</>,
          a: ({ children: c, href }) => (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {c}
            </a>
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
});
