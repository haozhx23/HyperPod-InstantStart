import React from 'react';
import { localeTag } from '../i18n';

/**
 * One line of a Pod log. Memoized: a log window shows thousands of lines and gets new ones all
 * the time; a line that is already shown must not be rendered again.
 */
const LogLine = React.memo(({ line, podName, color }) => (
  <div style={{ marginBottom: 1 }}>
    <span style={{ color: 'var(--theme-text-muted)', fontSize: 10 }}>
      {new Date(line.timestamp).toLocaleTimeString(localeTag())}
    </span>
    {podName && (
      <span style={{ color, fontWeight: 'bold', marginLeft: 8 }}>[{podName}]</span>
    )}
    <span style={{ color: line.isError ? 'var(--theme-error-text)' : 'var(--theme-code-text)', marginLeft: 8, whiteSpace: 'pre-wrap' }}>
      {line.text}
    </span>
  </div>
));

export default LogLine;
