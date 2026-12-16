import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, FileUp, TriangleAlert, Upload } from 'lucide-react';
import {
  buildImportPlan,
  IMPORT_TARGET_LABELS,
  IMPORT_TARGETS,
  suggestMapping,
  type ImportTarget,
} from '@yanuka/core';
import { decodeCsvBytes, detectSeparator, parseCsv, readXlsx } from '@yanuka/utils';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@yanuka/ui';
import { useImportContacts } from '../hooks/use-contacts';

const PREVIEW_ROWS = 3;

/** One table to import: a CSV file, or one worksheet of an Excel file. */
interface ImportSource {
  /** The worksheet's name; null for a CSV, which has one table. */
  sheet: string | null;
  headers: string[];
  rows: string[][];
  mapping: ImportTarget[];
  include: boolean;
}

interface LoadedFile {
  name: string;
  sources: ImportSource[];
}

/** What to do with a row whose phone number is already in the database. */
type ExistingMode = 'skip' | 'merge' | 'import';

const EXISTING_MODE_LABELS: Record<ExistingMode, string> = {
  skip: 'לדלג עליהם',
  merge: 'למזג לתוך הקיים',
  import: 'לייבא בכל זאת',
};

/** A row matched to existing contacts, keyed `${sourceIndex}:${row}`. */
type ExistingMatches = Map<string, Array<{ id: string; displayName: string }>>;

const rowKey = (sourceIndex: number, row: number) => `${sourceIndex}:${row}`;

interface ImportOutcome {
  created: number;
  skipped: number;
  merged: number;
  failures: Array<{ sheet: string | null; row: number; name: string; error: string }>;
}

const isExcel = (name: string) => /\.xlsx$/i.test(name);

/**
 * A worksheet is offered for import only if something in it looks like a
 * person — a name or a phone column. A lookup sheet ("ערכים נתמכים": the
 * drop-down lists of an old workbook) is shown but left unticked.
 */
const looksLikeContacts = (mapping: ImportTarget[]) =>
  mapping.includes('displayName') || mapping.includes('phone');

/**
 * CSV import: pick a file, correct the column mapping, import.
 *
 * The mapping step is never skipped — auto-detection fills it in, but the user
 * confirms with the actual data visible under each column. Rows that cannot be
 * imported (no name, in practice) are reported with their row numbers rather
 * than aborting the rest: the archive being imported here is decades old, and
 * three malformed rows must not hold back three hundred good ones.
 *
 * An Excel workbook (.xlsx) is read directly, every worksheet at once: each
 * sheet gets its own mapping and checkbox, and every contact imported from a
 * sheet is tagged with the sheet's name ("תומכים, חו\"ל"), so the division
 * the old workbook kept survives as a tag that search and categories can use.
 *
 * Before anything is written, every row with a phone number is checked
 * against the database. Rows whose number is already saved are counted, and
 * the user chooses: skip them (the default, so importing the same file twice
 * changes nothing), merge them into the existing contact (lossless, via the
 * same merge as the duplicates screen), or import them anyway.
 */
export function ImportScreen() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const importContacts = useImportContacts();
  // The lookup result is stored with the plan it was computed for, so a
  // stale result is never shown for a changed plan (and nothing is reset
  // synchronously inside the effect).
  const [lookup, setLookup] = useState<{ for: unknown; found: ExistingMatches } | null>(null);
  const [checking, setChecking] = useState<{ for: unknown; checked: number; of: number } | null>(
    null,
  );
  const [existingMode, setExistingMode] = useState<ExistingMode>('skip');

  const plans = useMemo(
    () =>
      (file?.sources ?? []).map((source) =>
        source.include
          ? buildImportPlan(
              source.rows,
              source.mapping,
              source.sheet
                ? `ייבוא Excel — ${file?.name} — ${source.sheet}`
                : `ייבוא CSV — ${file?.name}`,
            )
          : [],
      ),
    [file],
  );
  const total = plans.reduce((sum, plan) => sum + plan.length, 0);
  const importableCount = plans.reduce(
    (sum, plan) => sum + plan.filter((row) => row.input !== null).length,
    0,
  );
  const placeholderCount = plans.reduce(
    (sum, plan) => sum + plan.filter((row) => row.input?.displayName.startsWith('ללא שם')).length,
    0,
  );
  const skippedCount = total - importableCount;

  // Check every importable row against the database whenever the plan
  // changes (a new file, a sheet ticked, a column remapped).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const found: ExistingMatches = new Map();
      const jobs = plans.flatMap((plan, sourceIndex) =>
        plan.filter((row) => row.input !== null).map((row) => ({ sourceIndex, row })),
      );
      let next = 0;
      let checked = 0;
      // A few lookups in flight at once: each is a small indexed query, and
      // a thousand-row archive should be checked in seconds, not minutes.
      const worker = async () => {
        while (!cancelled && next < jobs.length) {
          const { sourceIndex, row } = jobs[next++]!;
          try {
            const matches = await importContacts.findExisting(row.input!);
            if (matches.length > 0) {
              found.set(
                rowKey(sourceIndex, row.row),
                matches.map((contact) => ({ id: contact.id, displayName: contact.displayName })),
              );
            }
          } catch {
            // A failed lookup only means the row is not flagged.
          }
          checked += 1;
          if (checked % 50 === 0 && !cancelled)
            setChecking({ for: plans, checked, of: jobs.length });
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      if (cancelled) return;
      if (!cancelled) setLookup({ for: plans, found });
    })();
    return () => {
      cancelled = true;
    };
    // `importContacts` is a fresh object each render; the plan is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plans]);

  const existing = lookup && lookup.for === plans ? lookup.found : null;
  const existingCount = existing?.size ?? 0;
  const toWriteCount = existingMode === 'skip' ? importableCount - existingCount : importableCount;

  const updateSource = (index: number, change: (source: ImportSource) => ImportSource) =>
    setFile((current) =>
      current
        ? {
            ...current,
            sources: current.sources.map((source, i) => (i === index ? change(source) : source)),
          }
        : current,
    );

  const onFile = async (picked: File) => {
    setReadError(null);
    setOutcome(null);
    setProgress(null);
    try {
      const bytes = new Uint8Array(await picked.arrayBuffer());
      let sources: ImportSource[];
      if (isExcel(picked.name)) {
        sources = readXlsx(bytes)
          .filter((sheet) => sheet.headers.length > 0 && sheet.rows.length > 0)
          .map((sheet) => {
            const mapping = suggestMapping(sheet.headers);
            return { sheet: sheet.name, ...sheet, mapping, include: looksLikeContacts(mapping) };
          });
      } else {
        const text = decodeCsvBytes(bytes);
        const parsed = parseCsv(text, detectSeparator(text));
        sources =
          parsed.headers.length > 0 && parsed.rows.length > 0
            ? [
                {
                  sheet: null,
                  headers: parsed.headers,
                  rows: parsed.rows,
                  mapping: suggestMapping(parsed.headers),
                  include: true,
                },
              ]
            : [];
      }
      if (sources.length === 0) {
        setReadError('הקובץ ריק, או שאין בו שורת כותרות ולפחות שורת נתונים אחת.');
        setFile(null);
        return;
      }
      setFile({ name: picked.name, sources });
    } catch {
      setReadError('קריאת הקובץ נכשלה. ודא שזהו קובץ CSV או Excel (‎.xlsx).');
      setFile(null);
    }
  };

  const runImport = async () => {
    if (!file) {
      return;
    }
    setProgress(0);
    const failures: ImportOutcome['failures'] = [];
    let created = 0;
    let skipped = 0;
    let merged = 0;
    let done = 0;
    for (const [index, source] of file.sources.entries()) {
      const plan = plans[index] ?? [];
      if (!source.include || plan.length === 0) continue;
      let tagIds: string[] = [];
      if (source.sheet) {
        try {
          tagIds = [(await importContacts.ensureTag(source.sheet)).id];
        } catch {
          // A tag is a convenience; the sheet name is in the source field too.
        }
      }
      for (const row of plan) {
        try {
          const matches = existing?.get(rowKey(index, row.row));
          if (row.input && matches && existingMode === 'skip') {
            skipped += 1;
          } else if (row.input && matches && existingMode === 'merge') {
            // Create, then merge into the existing contact: the same lossless
            // merge as the duplicates screen, so nothing in the row is lost.
            const fresh = await importContacts.create({
              ...row.input,
              tagIds: [...row.input.tagIds, ...tagIds],
            });
            await importContacts.mergeInto(matches[0]!.id, fresh.id);
            merged += 1;
          } else if (row.input) {
            await importContacts.create({ ...row.input, tagIds: [...row.input.tagIds, ...tagIds] });
            created += 1;
          } else {
            failures.push({ sheet: source.sheet, row: row.row, name: '—', error: row.error ?? '' });
          }
        } catch (error) {
          failures.push({
            sheet: source.sheet,
            row: row.row,
            name: row.input?.displayName ?? '—',
            error: error instanceof Error ? error.message : String(error),
          });
        }
        done += 1;
        setProgress(done);
      }
    }
    importContacts.invalidate();
    setOutcome({ created, skipped, merged, failures });
    setProgress(null);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div className="flex items-center gap-3">
        <Button asChild variant="ghost" size="icon" aria-label="חזרה להגדרות">
          <Link to="/settings">
            <ArrowRight className="size-4" aria-hidden />
          </Link>
        </Button>
        <h1 className="text-xl font-semibold">ייבוא אנשי קשר מקובץ</h1>
      </div>

      {outcome ? (
        <ImportSummary
          outcome={outcome}
          onRestart={() => {
            setFile(null);
            setOutcome(null);
          }}
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileUp className="size-4" aria-hidden />
                קובץ
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">
                נתמכים קובצי Excel (‎.xlsx, כל הגיליונות בבת אחת) וקובצי CSV מ־Google Contacts או
                מ־Outlook. השורה הראשונה בכל גיליון היא שורת הכותרות.
              </p>
              <input
                ref={fileInput}
                type="file"
                accept=".csv,text/csv,.txt,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="hidden"
                data-testid="import-file-input"
                onChange={(event) => {
                  const picked = event.target.files?.[0];
                  if (picked) {
                    void onFile(picked);
                  }
                  event.target.value = '';
                }}
              />
              <div className="flex items-center gap-3">
                <Button onClick={() => fileInput.current?.click()} disabled={progress !== null}>
                  <Upload className="size-4" aria-hidden />
                  בחירת קובץ
                </Button>
                {file ? (
                  <span className="text-sm">
                    {file.name}
                    <span className="text-muted-foreground">
                      {' '}
                      · {file.sources.length > 1 ? `${file.sources.length} גיליונות · ` : ''}
                      {file.sources.reduce((sum, source) => sum + source.rows.length, 0)} שורות
                      נתונים
                    </span>
                  </span>
                ) : null}
              </div>
              {readError ? (
                <Alert variant="destructive">
                  <TriangleAlert className="size-4" aria-hidden />
                  <AlertDescription>{readError}</AlertDescription>
                </Alert>
              ) : null}
            </CardContent>
          </Card>

          {file
            ? file.sources.map((source, sourceIndex) => (
                <SourceMapping
                  key={`${source.sheet ?? 'csv'}-${sourceIndex}`}
                  source={source}
                  disabled={progress !== null}
                  onInclude={(include) => updateSource(sourceIndex, (s) => ({ ...s, include }))}
                  onMap={(column, target) =>
                    updateSource(sourceIndex, (s) => {
                      const mapping = [...s.mapping];
                      mapping[column] = target;
                      return { ...s, mapping };
                    })
                  }
                />
              ))
            : null}

          {file ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={() => void runImport()}
                disabled={toWriteCount === 0 || existing === null || progress !== null}
                data-testid="run-import"
              >
                {progress !== null
                  ? `מייבא… ${progress} / ${total}`
                  : existing === null
                    ? checking && checking.for === plans
                      ? `בודק מול המאגר… ${checking.checked} / ${checking.of}`
                      : 'בודק מול המאגר…'
                    : `ייבוא ${toWriteCount} אנשי קשר`}
              </Button>
              {placeholderCount > 0 ? (
                <Badge variant="secondary">
                  {placeholderCount} בלי שם ייובאו בשם זמני „ללא שם"
                </Badge>
              ) : null}
              {skippedCount > 0 ? (
                <Badge variant="secondary">{skippedCount} שורות ריקות ידווחו בסיכום</Badge>
              ) : null}
            </div>
          ) : null}

          {file && existingCount > 0 ? (
            <Alert data-testid="existing-notice">
              <TriangleAlert className="size-4" aria-hidden />
              <AlertDescription className="space-y-3">
                <p>
                  <strong className="numeric">{existingCount}</strong> שורות בקובץ הן של אנשי קשר
                  שכבר שמורים במאגר (אותו מספר טלפון).
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">מה לעשות איתם?</span>
                  <Select
                    value={existingMode}
                    onValueChange={(value) => setExistingMode(value as ExistingMode)}
                    disabled={progress !== null}
                  >
                    <SelectTrigger className="w-48" data-testid="existing-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(EXISTING_MODE_LABELS) as ExistingMode[]).map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {EXISTING_MODE_LABELS[mode]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <p className="text-xs text-muted-foreground">
                  {existingMode === 'skip'
                    ? 'הם לא ייובאו. כך ייבוא חוזר של אותו קובץ לא יוצר כפילויות.'
                    : existingMode === 'merge'
                      ? 'הפרטים מהקובץ יתווספו לאיש הקשר הקיים. שום מידע לא נמחק; שדות סותרים נשמרים בהערות.'
                      : 'ייווצרו כאנשי קשר חדשים, ויופיעו אחר כך במסך הכפילויות.'}
                </p>
              </AlertDescription>
            </Alert>
          ) : null}
        </>
      )}
    </div>
  );
}

function ImportSummary({ outcome, onRestart }: { outcome: ImportOutcome; onRestart: () => void }) {
  return (
    <Card data-testid="import-summary">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CheckCircle2 className="size-4 text-primary" aria-hidden />
          הייבוא הסתיים
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm">
          נוצרו <strong className="numeric">{outcome.created}</strong> אנשי קשר.
          {outcome.merged > 0 ? (
            <>
              {' '}
              <strong className="numeric">{outcome.merged}</strong> מוזגו לאנשי קשר קיימים.
            </>
          ) : null}
          {outcome.skipped > 0 ? (
            <>
              {' '}
              <strong className="numeric">{outcome.skipped}</strong> דולגו כי כבר קיימים במאגר.
            </>
          ) : null}
          {outcome.failures.length > 0 ? (
            <>
              {' '}
              <strong className="numeric">{outcome.failures.length}</strong> שורות לא יובאו:
            </>
          ) : null}
        </p>
        {outcome.failures.length > 0 ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>גיליון</TableHead>
                  <TableHead className="w-20">שורה</TableHead>
                  <TableHead>שם</TableHead>
                  <TableHead>סיבה</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {outcome.failures.map((failure) => (
                  <TableRow key={`${failure.sheet ?? ''}-${failure.row}`}>
                    <TableCell>{failure.sheet ?? '—'}</TableCell>
                    <TableCell className="numeric">{failure.row}</TableCell>
                    <TableCell>{failure.name}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{failure.error}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
        <div className="flex gap-3">
          <Button asChild>
            <Link to="/contacts">לרשימת אנשי הקשר</Link>
          </Button>
          <Button variant="outline" onClick={onRestart}>
            ייבוא קובץ נוסף
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SourceMapping({
  source,
  disabled,
  onInclude,
  onMap,
}: {
  source: ImportSource;
  disabled: boolean;
  onInclude: (include: boolean) => void;
  onMap: (column: number, target: ImportTarget) => void;
}) {
  const checkboxId = `include-${source.sheet ?? 'csv'}`;
  return (
    <Card data-testid="import-source">
      <CardHeader className="flex-row items-center justify-between gap-3">
        <CardTitle className="text-base">
          {source.sheet ? `גיליון „${source.sheet}"` : 'התאמת עמודות'}
          <span className="ms-2 text-sm font-normal text-muted-foreground">
            {source.rows.length} שורות
          </span>
        </CardTitle>
        {source.sheet ? (
          <label htmlFor={checkboxId} className="flex items-center gap-2 text-sm">
            <Checkbox
              id={checkboxId}
              checked={source.include}
              disabled={disabled}
              onCheckedChange={(checked) => onInclude(checked === true)}
              aria-label={`לייבא את הגיליון ${source.sheet}`}
            />
            לייבא את הגיליון
          </label>
        ) : null}
      </CardHeader>
      {source.include ? (
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            לכל עמודה נבחר שדה יעד. עמודות שסומנו „התעלם" לא ייובאו.
            {source.sheet ? ` כל איש קשר מהגיליון יקבל את התגית „${source.sheet}".` : ''}
          </p>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>עמודה בקובץ</TableHead>
                  <TableHead>ייובא כ־</TableHead>
                  <TableHead>דוגמאות מהקובץ</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {source.headers.map((header, index) => (
                  <TableRow key={`${header}-${index}`}>
                    <TableCell className="font-medium">{header || '(ללא כותרת)'}</TableCell>
                    <TableCell>
                      <Select
                        value={source.mapping[index]}
                        onValueChange={(value) => onMap(index, value as ImportTarget)}
                      >
                        <SelectTrigger className="w-44" data-testid={`mapping-${index}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {IMPORT_TARGETS.map((target) => (
                            <SelectItem key={target} value={target}>
                              {IMPORT_TARGET_LABELS[target]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="max-w-64 truncate text-sm text-muted-foreground">
                      {source.rows
                        .map((row) => row[index])
                        .filter(Boolean)
                        .slice(0, PREVIEW_ROWS)
                        .join(' · ') || '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      ) : null}
    </Card>
  );
}
