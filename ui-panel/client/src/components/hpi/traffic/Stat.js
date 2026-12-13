import React from 'react';
import './traffic.css';

// 一个关键数字（标签 + 数值 + 单位）。
export default function Stat({ label, value, unit, title }) {
  const shown = value === null || value === undefined || value === '' ? '—' : value;
  return (
    <div className="hpi-t-stat" title={title}>
      <div className="hpi-t-stat-label">{label}</div>
      <div className="hpi-t-stat-num">
        <span>{shown}</span>
        {unit && shown !== '—' ? <span className="hpi-t-stat-unit">{unit}</span> : null}
      </div>
    </div>
  );
}

export const fmt = (v, digits = 0) => (typeof v === 'number' && Number.isFinite(v)
  ? v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 })
  : null);
