import React, { useMemo } from 'react';
import './hpi.css';

// 只读 YAML：行号 + 键 / 值 / 注释三色高亮（主题变量配色），不引入高亮库。
// 外框用 dynamic-theme.css 的公共代码块样式 .theme-code-block。Deploy 预览与 Events & YAML 共用。
const LINE = /^(\s*)(- )?([^\s:#][^:#]*?):(\s|$)(.*)$/;

function renderLine(line) {
  const comment = line.match(/^(\s*)(#.*)$/);
  if (comment) return [comment[1], <span key="c" className="c">{comment[2]}</span>];
  const m = line.match(LINE);
  if (!m) return [line];
  const [, indent, dash = '', key, sep, rest] = m;
  return [indent, dash, <span key="k" className="k">{key}</span>, `:${sep}`, rest ? <span key="v" className="v">{rest}</span> : null];
}

export default function YamlView({ text, maxHeight, label }) {
  const lines = useMemo(() => String(text || '').replace(/\n$/, '').split('\n'), [text]);
  return (
    <pre className="theme-code-block hpi-yaml" style={maxHeight ? { maxHeight } : undefined} aria-label={label || 'YAML'}>
      {lines.map((l, i) => (
        <div key={i}>
          <span className="ln">{i + 1}</span>
          {renderLine(l)}
        </div>
      ))}
    </pre>
  );
}
