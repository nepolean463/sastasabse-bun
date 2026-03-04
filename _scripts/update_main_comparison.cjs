const fs = require('fs');

const file = "/home/nepo/antigravity/src/main.js";
let content = fs.readFileSync(file, 'utf-8');

// The multiline block to target
const blockSubRow = `  tableHtml += \`<tr style="background:rgba(255,255,255,0.02)" id="comparison-subtotal-row">
    <td><strong>Subtotal</strong> <span style="font-size:0.7rem;color:var(--text-muted)">(<abbr title="Radio buttons let you choose which variant is counted">selected variants</abbr>)</span></td>
    \${computedSubtotals.map((s) => \`<td><div class="price-cell" style="font-size:1.05rem">₹\${s.subtotal.toFixed(2)}</div></td>\`).join('')}
  </tr>\`;`;

const blockFeesRow = `  tableHtml += \`<tr id="comparison-fees-row">
    <td><span style="color:var(--text-muted)">+ Delivery &amp; Fees</span></td>
    \${computedSubtotals.map((s) => \`<td><span style="color:\${s.totalFees === 0 ? 'var(--emerald-400)' : 'var(--amber-400)'};font-size:0.85rem">\${s.totalFees === 0 ? 'FREE' : '₹' + s.totalFees.toFixed(2)}</span></td>\`).join('')}
  </tr>\`;`;

const blockGrandRowTgt1 = `  const lowestTotal = Math.min(...computedSubtotals.map((s) => s.grandTotal));`;
const blockGrandRowTgt2 = `  tableHtml += \`<tr style="background:rgba(255,255,255,0.03)" id="comparison-grand-row">
    <td><strong style="font-size:1.05rem">Grand Total</strong></td>
    \${computedSubtotals.map((s) => \`<td><div class="price-cell \${s.grandTotal === lowestTotal ? 'cheapest' : ''}" style="font-size:1.1rem">₹\${s.grandTotal.toFixed(2)}</div></td>\`).join('')}
  </tr>\`;`;

const blockGrandRowReplace1 = `  const lowestTotal = Math.min(...computedSubtotals.map((s) => s.subtotal));`;
const blockGrandRowReplace2 = `  tableHtml += \`<tr style="background:rgba(255,255,255,0.03)" id="comparison-grand-row">
    <td><strong style="font-size:1.05rem">Total</strong> <span style="font-size:0.75rem;color:var(--text-muted);font-weight:normal">(items only)</span></td>
    \${computedSubtotals.map((s) => \`<td><div class="price-cell \${s.subtotal === lowestTotal ? 'cheapest' : ''}" style="font-size:1.1rem">₹\${s.subtotal.toFixed(2)}</div></td>\`).join('')}
  </tr>\`;`;

content = content.replace(blockSubRow + '\n', "");
content = content.replace(blockFeesRow + '\n', "");

content = content.replace(blockGrandRowTgt1, blockGrandRowReplace1);
content = content.replace(blockGrandRowTgt2, blockGrandRowReplace2);

fs.writeFileSync(file, content, 'utf-8');
console.log("Successfully replaced comparison rendering via .cjs script");
