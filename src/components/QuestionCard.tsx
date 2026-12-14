import { useState } from "react";
import { t } from "../i18n";
import type { AskQuestion } from "../lib/questions";
import { Icon } from "./Icon";
import { Markdown } from "./Markdown";

export function QuestionCard({ question, onAnswer }: { question: AskQuestion; onAnswer(text: string): void }) {
  const [custom, setCustom] = useState(!question.options.length);
  const [text, setText] = useState("");
  const submit = () => { if (text.trim()) onAnswer(text.trim()); };
  return <section className="ask ask-pending" aria-label={question.question}>
    <div className="ask-question"><Icon name="chat" size={34} /><Markdown text={question.question} compact /></div>
    <div className="ask-options">
      {question.options.map((option, i) => {
        const detail = /^(.+?)\s+(\([^()]+\))$/.exec(option);
        return <button type="button" className="ask-option" key={option} onClick={() => onAnswer(option)}>
          <span className="ask-n" aria-hidden="true">{i + 1}</span>
          <span>{detail ? <>{detail[1]} <span className="ask-detail">{detail[2]}</span></> : option}</span>
          <Icon name="send" size={16} />
        </button>;
      })}
      <div className="ask-write">
        <button type="button" className="ask-custom" aria-expanded={custom}
          onClick={() => setCustom(!custom)}>
          <Icon name="pencil" size={18} />{t.chat.askCustom}<Icon name="chevron" size={16} />
        </button>
        {custom && <div className="ask-other">
          <textarea autoFocus rows={2} value={text} placeholder={t.chat.askOther} aria-label={t.chat.askCustom}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }} />
          <button type="button" className="btn btn-small btn-primary" onClick={submit} disabled={!text.trim()}>{t.chat.send}<Icon name="arrowUp" size={15} /></button>
        </div>}
      </div>
    </div>
  </section>;
}
