const fs = require('fs');
let lines = fs.readFileSync('/home/nepo/antigravity/src/main.js', 'utf8').split('\n');

let subRowStart = -1, feeRowStart = -1, grandRowStart = -1;

for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes('id="comparison-subtotal-row"')) subRowStart = i;
  if (lines[i].includes('id="comparison-fees-row"')) feeRowStart = i;
  if (lines[i].includes('id="comparison-grand-row"')) grandRowStart = i;
  
  if (lines[i].includes('const lowestTotal = Math.min(...computedSubtotals.map((s) => s.grandTotal));')) {
      lines[i] = '  const lowestTotal = Math.min(...computedSubtotals.map((s) => s.subtotal));';
  }
}

if (subRowStart > -1) {
    let emptyRow = "  // previously subtotal row";
    lines[subRowStart] = emptyRow;
    lines[subRowStart+1] = "";
    lines[subRowStart+2] = "";
    lines[subRowStart+3] = "";
}

if (feeRowStart > -1) {
    let emptyRow = "  // previously fees row";
    lines[feeRowStart] = emptyRow;
    lines[feeRowStart+1] = "";
    lines[feeRowStart+2] = "";
    lines[feeRowStart+3] = "";
}

if (grandRowStart > -1) {
    lines[grandRowStart+1] = '    <td><strong style="font-size:1.05rem">Total</strong> <span style="font-size:0.75rem;color:var(--text-muted);font-weight:normal">(items only)</span></td>';
    // Modify line +2 correctly without triggering format string parsing issues:
    let htmlLine = lines[grandRowStart+2];
    htmlLine = htmlLine.replace(/s\.grandTotal/g, 's.subtotal');
    lines[grandRowStart+2] = htmlLine;
}

fs.writeFileSync('/home/nepo/antigravity/src/main.js', lines.join('\n'));
console.log('Successfully completed!');
