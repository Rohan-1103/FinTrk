import type {CSSProperties} from 'react'

// All Recharts tooltips share compact sizing and theme-aware contrast.
export const compactTooltipProps={
 contentStyle:{fontSize:'var(--chart-font-size, 11px)',lineHeight:1.35,padding:'6px 8px',maxWidth:200,whiteSpace:'normal',background:'var(--surface)',border:'1px solid var(--border)',borderRadius:10,color:'var(--text)'} satisfies CSSProperties,
 itemStyle:{fontSize:'var(--chart-font-size, 11px)',lineHeight:1.35,padding:'2px 0',color:'var(--text)'} satisfies CSSProperties,
 labelStyle:{fontSize:'var(--chart-font-size, 11px)',fontWeight:600,margin:0,marginBottom:3,color:'var(--text)'} satisfies CSSProperties,
 wrapperStyle:{maxWidth:210,outline:'none'} satisfies CSSProperties,
 cursor:{fill:'var(--secondary)',fillOpacity:0.28,stroke:'var(--border)'},
}
