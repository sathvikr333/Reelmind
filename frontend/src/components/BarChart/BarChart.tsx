import { useState, type CSSProperties } from 'react';
import './BarChart.css';

export interface BarDatum {
  label: string;
  value: number;
}

interface BarChartProps {
  data: BarDatum[];
  /** Describes what the numbers are, used in the tooltip and the table: "films". */
  unit: string;
  /** "vertical" = columns over time; "horizontal" = ranked list of categories. */
  orientation?: 'vertical' | 'horizontal';
  /** A sentence for screen readers describing the whole chart. */
  summary: string;
}

/*
  A small bar chart in plain HTML/CSS: no chart library needed for this.
  One series, so no legend. Bars are thin with a rounded data end, sit on the
  baseline, and the only value shown on the chart is the hovered/focused one
  (labelling every bar would be noise). "View as table" gives screen-reader
  and keyboard users the exact numbers.
*/
export function BarChart({ data, unit, orientation = 'vertical', summary }: BarChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const max = Math.max(1, ...data.map((d) => d.value));
  const peak = data.reduce((best, d, i) => (d.value > data[best].value ? i : best), 0);

  return (
    <figure className={`chart chart--${orientation}`}>
      <figcaption className="chart__summary">{summary}</figcaption>

      <button type="button" className="chart__toggle" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
        {asTable ? 'View as chart' : 'View as table'}
      </button>

      {asTable ? (
        <table className="chart__table">
          <thead>
            <tr>
              <th>{orientation === 'vertical' ? 'Month' : 'Genre'}</th>
              <th>{unit}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.label}>
                <td>{d.label}</td>
                <td>{d.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul className="chart__plot" onMouseLeave={() => setActive(null)}>
          {data.map((d, i) => {
            const shown = active === i || (active === null && i === peak && d.value > 0);
            const size = `${(d.value / max) * 100}%`;
            return (
              <li
                key={d.label}
                className={`chart__item${active === i ? ' is-active' : ''}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                tabIndex={0}
                aria-label={`${d.label}: ${d.value} ${unit}`}
              >
                <span className="chart__track" style={{ '--w': size } as CSSProperties}>
                  <span
                    className="chart__bar"
                    style={orientation === 'vertical' ? { height: size } : { width: size }}
                  />
                  {shown && (
                    <span className="chart__tip" role="tooltip">
                      {d.value} {unit}
                    </span>
                  )}
                </span>
                <span className="chart__label">{d.label}</span>
              </li>
            );
          })}
        </ul>
      )}
    </figure>
  );
}
