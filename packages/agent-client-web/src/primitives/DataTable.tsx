import { useEffect, useRef, type ReactNode } from 'react';
import { rootClass } from './classes.js';

export interface DataColumn<Row> {
  key: string;
  header: ReactNode;
  /** The cell: defaults to `row[key]`. */
  render?: (row: Row) => ReactNode;
  /** A figure: right-aligned in tabular digits. */
  numeric?: boolean;
  /** The header's text for the card's label when `header` is not a string. */
  label?: string;
}

/**
 * A table of rows. Wide, it is a table with a sticky-looking header, figures right-aligned and row actions in the last column. Below 600 px
 * of its own width it becomes a list of cards (`collapse="cards"`, the default): each row a card of label and value pairs, its actions at
 * the foot, each value after its label (the label is a real element, hidden from assistive technology, which reads the value under its column header);
 * or it scrolls sideways under a fade (`collapse="scroll"`). The roles are written out, so a browser that drops table
 * semantics for a block layout keeps them. Every row needs `rowKey`; `caption` names the table.
 */
export function DataTable<Row>({ caption, columns, rows, rowKey, rowActions, actionsLabel, collapse = 'cards', className }: {
  caption: string; columns: readonly DataColumn<Row>[]; rows: readonly Row[]; rowKey: (row: Row) => string;
  rowActions?: (row: Row) => ReactNode; actionsLabel?: string; collapse?: 'cards' | 'scroll'; className?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = wrap.current;
    if (!node || collapse !== 'scroll') return;
    const update = () => {
      node.toggleAttribute('data-fade-end', node.scrollLeft + node.clientWidth < node.scrollWidth - 1);
      node.toggleAttribute('data-fade-start', node.scrollLeft > 0);
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(node);
    return () => { node.removeEventListener('scroll', update); observer?.disconnect(); };
  }, [collapse, rows.length]);
  const labelOf = (column: DataColumn<Row>) => column.label ?? (typeof column.header === 'string' ? column.header : column.key);
  return <div ref={wrap} className={rootClass('orchard-table-wrap', className)} data-collapse={collapse}>
    <table className="orchard-table" role="table" aria-label={caption}>
      <thead role="rowgroup"><tr role="row">
        {columns.map(column => <th key={column.key} role="columnheader" scope="col" data-numeric={column.numeric ? '' : undefined}>{column.header}</th>)}
        {rowActions ? <th role="columnheader" scope="col" className="orchard-table-actions">{actionsLabel ?? ''}</th> : null}
      </tr></thead>
      <tbody role="rowgroup">{rows.map(row => <tr key={rowKey(row)} role="row">
        {columns.map(column => <td key={column.key} role="cell" data-label={labelOf(column)} data-numeric={column.numeric ? '' : undefined}>
          <span className="orchard-table-label" aria-hidden="true">{labelOf(column)}</span>
          <span className="orchard-table-value">{column.render ? column.render(row) : String((row as Record<string, unknown>)[column.key] ?? '')}</span></td>)}
        {rowActions ? <td role="cell" className="orchard-table-actions">{rowActions(row)}</td> : null}
      </tr>)}</tbody>
    </table>
  </div>;
}
