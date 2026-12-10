/**
 * The version the app expects the pasted script to report. Raise it when the script below changes.
 * 1: read and write. 2 (1.21): row colors, and "read" returns them as `bg`. 3 (1.22): only the cells the dialer
 * changes are written (never the rows in between), rows are painted with one call per color, and an error inside the
 * script comes back as a readable message. Answers of versions 1 and 2 are still understood.
 */
export const SCRIPT_VERSION = 3;

/**
 * The Google Apps Script the rep pastes into their sheet once (Extensions > Apps Script).
 * It only does two things for a caller that knows the key: read the tab, and write cells into given rows
 * (and paint those rows in the color of the result) after checking that those rows still hold the lead the app expects.
 */
export function sheetsScript(key: string): string {
  return `// Auto-Next Dialer: Google Sheets connection (version ${SCRIPT_VERSION})
// Paste this into Extensions > Apps Script in your sheet, save, then Deploy > New deployment > Web app.
// Execute as: Me. Who has access: Anyone. The key below keeps everyone but your dialer out.
var KEY = ${JSON.stringify(key)};
var VERSION = ${SCRIPT_VERSION};

function doPost(e) {
  var p;
  try { p = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'Bad request' }); }
  try {
    return handle(p);
  } catch (err) {
    // Without this, Google answers with an error page the dialer cannot read.
    return out({ ok: false, error: 'The sheet script stopped: ' + ((err && err.message) || err) });
  }
}

function doGet() {
  return out({ ok: true, version: VERSION, hello: 'Auto-Next Dialer connection is installed. Use the dialer to connect.' });
}

function handle(p) {
  if (!p || p.key !== KEY) return out({ ok: false, error: 'Wrong key' });
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = p.tab ? ss.getSheetByName(p.tab) : ss.getSheets()[0];
  if (!sh) return out({ ok: false, error: 'There is no tab named "' + p.tab + '" in this sheet' });

  if (p.action === 'read') {
    var bg = sh.getRange(1, 1, Math.max(1, sh.getLastRow()), 1).getBackgrounds().map(function (r) { return r[0]; });
    return out({ ok: true, version: VERSION, name: ss.getName(), tab: sh.getName(), rows: sh.getDataRange().getDisplayValues(), bg: bg });
  }

  if (p.action === 'write') {
    var lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      var range = sh.getDataRange();
      var values = range.getDisplayValues();
      var width = Math.max(1, values[0].length);
      var written = 0, skipped = [], touched = {}, paint = {};
      (p.updates || []).forEach(function (u) {
        var r = u.row - 1;
        if (r < 1 || r >= values.length) { skipped.push(u.row); return; }
        var same = (u.expect || []).every(function (x) {
          return String(values[r][x.col - 1] == null ? '' : values[r][x.col - 1]).trim() === String(x.value).trim();
        });
        if (!same) { skipped.push(u.row); return; }
        (u.set || []).forEach(function (x) {
          while (values[r].length < x.col) values[r].push('');
          values[r][x.col - 1] = x.value;
          if (!touched[x.col]) touched[x.col] = {};
          touched[x.col][u.row] = true;
        });
        // The color of the result, over the whole row of the table. Painted below, one call per color.
        if (u.color === 'none' || /^#[0-9a-fA-F]{6}$/.test(String(u.color || ''))) paint[u.row] = u.color;
        written++;
      });
      // Only the cells that were set are written: a run of rows one under the other in one go, never the rows in
      // between (writing those back would turn their shown text into new input and break formulas and notes).
      Object.keys(touched).forEach(function (c) {
        var col = Number(c);
        var rows = Object.keys(touched[c]).map(Number).sort(function (a, b) { return a - b; });
        var i = 0;
        while (i < rows.length) {
          var j = i;
          while (j + 1 < rows.length && rows[j + 1] === rows[j] + 1) j++;
          var block = [];
          for (var k = i; k <= j; k++) block.push([values[rows[k] - 1][col - 1] == null ? '' : values[rows[k] - 1][col - 1]]);
          sh.getRange(rows[i], col, block.length, 1).setValues(block);
          i = j + 1;
        }
      });
      var byColor = {};
      Object.keys(paint).forEach(function (row) {
        var c = paint[row];
        if (!byColor[c]) byColor[c] = [];
        byColor[c].push(sh.getRange(Number(row), 1, 1, width).getA1Notation());
      });
      Object.keys(byColor).forEach(function (c) {
        // Taking a color away is rare (a lead back to Queued) and done row by row, where null is known to clear it.
        if (c === 'none') byColor[c].forEach(function (a1) { sh.getRange(a1).setBackground(null); });
        else sh.getRangeList(byColor[c]).setBackground(c);
      });
      return out({ ok: true, version: VERSION, written: written, skipped: skipped });
    } finally {
      lock.releaseLock();
    }
  }
  return out({ ok: false, error: 'Unknown action' });
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
}
