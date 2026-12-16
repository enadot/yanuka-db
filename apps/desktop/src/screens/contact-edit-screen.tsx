import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, PhoneCall, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { ContactInputSchema } from '@yanuka/validation';
import type { z } from 'zod';
import { PHONE_KINDS } from '@yanuka/types';
import { initials, type ContactInput, type DuplicateCandidate } from '@yanuka/core';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  ContactAvatar,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Skeleton,
  Textarea,
} from '@yanuka/ui';
import { useContact, useCreateContact, useTags, useUpdateContact } from '../hooks/use-contacts';
import { useRepository } from '../lib/repository';
import { useDebouncedValue } from '../hooks/use-debounced-value';

const PHONE_KIND_LABELS: Record<string, string> = {
  mobile: 'נייד',
  office: 'משרד',
  home: 'בית',
  whatsapp: 'וואטסאפ',
  fax: 'פקס',
  assistant: 'מזכירות',
  other: 'אחר',
};

/**
 * What the form holds while it is being edited.
 *
 * Distinct from `ContactInput`: the schema applies defaults, so its *input*
 * type has optional fields while its *output* type has all of them. The form
 * state is the former and the submit handler receives the latter, which is why
 * `useForm` is given both.
 */
type ContactFormValues = z.input<typeof ContactInputSchema>;

const EMPTY: ContactInput = {
  firstName: null,
  lastName: null,
  displayName: '',
  prefix: null,
  title: null,
  country: null,
  region: null,
  city: null,
  address: null,
  postalCode: null,
  profession: null,
  role: null,
  notes: null,
  reasonForSaving: null,
  source: null,
  introducedBy: null,
  introducedByContactId: null,
  isFavorite: false,
  phones: [],
  emails: [],
  aliases: [],
  specialties: [],
  languages: [],
  tagIds: [],
  categoryIds: [],
  organizations: [],
};

/** A new contact opens on an empty number, focused: the phone is entered first. */
const EMPTY_CREATE: ContactFormValues = {
  ...EMPTY,
  phones: [{ kind: 'mobile', raw: '', label: null, isPrimary: true }],
};

/** The duplicate reason both repositories attach to a shared number. */
const SAME_PHONE = 'אותו מספר טלפון';

/** Enough digits to say a number is "the same" one (the repositories compare the last 7). */
const hasCheckableNumber = (raw: string) => raw.replace(/\D/g, '').length >= 7;

export interface ContactEditScreenProps {
  mode: 'create' | 'edit';
}

/**
 * Create and edit a contact.
 *
 * Only the name is required. That is a product decision, not laziness: the
 * records worth the most here are the vague ones — "the electrician from
 * Antwerp, ask Adler" — and a form that insists on a phone number or a
 * structured first/last name would push exactly those out of the database.
 *
 * A new contact still starts on the phone field, because the number is the
 * one thing that tells for sure whether this person is already in the
 * archive: as soon as it matches a saved number, a warning under the field
 * offers the existing contact ("האם התכוונת ל…?") before anything else is
 * typed. It never blocks; "זה אדם אחר" dismisses it.
 */
export function ContactEditScreen({ mode }: ContactEditScreenProps) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const repository = useRepository();
  const { data: existing, isLoading } = useContact(mode === 'edit' ? id : undefined);
  const { data: tags = [] } = useTags();
  const createContact = useCreateContact();
  const updateContact = useUpdateContact();

  const form = useForm<ContactFormValues, unknown, ContactInput>({
    resolver: zodResolver(ContactInputSchema),
    defaultValues: mode === 'create' ? EMPTY_CREATE : EMPTY,
  });

  const phones = useFieldArray({ control: form.control, name: 'phones' });

  useEffect(() => {
    if (mode !== 'edit' || !existing) return;
    form.reset({
      ...EMPTY,
      firstName: existing.firstName,
      lastName: existing.lastName,
      displayName: existing.displayName,
      prefix: existing.prefix,
      title: existing.title,
      country: existing.country,
      region: existing.region,
      city: existing.city,
      address: existing.address,
      postalCode: existing.postalCode,
      profession: existing.profession,
      role: existing.role,
      notes: existing.notes,
      reasonForSaving: existing.reasonForSaving,
      source: existing.source,
      introducedBy: existing.introducedBy,
      isFavorite: existing.isFavorite,
      phones: existing.phones.map((phone) => ({
        id: phone.id,
        kind: phone.kind,
        raw: phone.raw,
        label: phone.label,
        isPrimary: phone.isPrimary,
      })),
      specialties: existing.specialties,
      tagIds: existing.tags.map((tag) => tag.id),
      // Only hand-pinned categories are part of the form; rule membership is
      // derived and an edit must not turn it into a pin.
      categoryIds: existing.categories
        .filter((category) => category.membership === 'manual')
        .map((category) => category.id),
    });
  }, [existing, form, mode]);

  // Duplicate check runs while typing rather than on submit, so the warning
  // arrives before the user has invested effort in a record that already exists.
  const watchedName = form.watch('displayName');
  const watchedPhones = form.watch('phones');
  const debouncedName = useDebouncedValue(watchedName ?? '', 400);
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[]>([]);
  const [dismissedPhoneMatches, setDismissedPhoneMatches] = useState<Set<string>>(new Set());

  // `watch` returns a fresh array on every render, so depending on it directly
  // would re-run the duplicate lookup continuously. The numbers themselves are
  // what the check actually reads, so a joined string is the stable dependency.
  const phoneKey = useDebouncedValue(
    (watchedPhones ?? []).map((phone) => phone.raw).join('|'),
    300,
  );

  useEffect(() => {
    const checkableNumber = phoneKey.split('|').some(hasCheckableNumber);
    if (mode === 'edit' || (debouncedName.trim().length < 2 && !checkableNumber)) {
      setDuplicates([]);
      return;
    }
    let cancelled = false;
    // The form holds the schema's *input* shape, where the defaulted fields are
    // still optional. Fill them in before crossing the repository boundary.
    const phonesForCheck = phoneKey
      .split('|')
      .filter(hasCheckableNumber)
      .map((raw) => ({ kind: 'mobile' as const, raw, label: null, isPrimary: false }));

    void repository
      .findDuplicates({ displayName: debouncedName, phones: phonesForCheck }, id)
      .then((found) => {
        if (!cancelled) setDuplicates(found);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [debouncedName, phoneKey, mode, repository, id]);

  // A shared number is near-proof and belongs beside the number; a shared name
  // alone is a hint and stays in the general notice above the form. The same
  // person can come back twice (two matching numbers), so the list is unique.
  const unique = (candidates: DuplicateCandidate[]) =>
    candidates.filter(
      (candidate, index) =>
        candidates.findIndex((c) => c.contact.id === candidate.contact.id) === index,
    );
  const phoneMatches = unique(
    duplicates.filter(
      (candidate) =>
        candidate.reasons.includes(SAME_PHONE) && !dismissedPhoneMatches.has(candidate.contact.id),
    ),
  );
  const nameMatches = unique(
    duplicates.filter((candidate) => !candidate.reasons.includes(SAME_PHONE)),
  );

  // The first number row exists before anything is typed; an untouched one is
  // not a number, and should not fail validation on save.
  const submit = (event: FormEvent<HTMLFormElement>) => {
    const current = form.getValues('phones') ?? [];
    const filled = current.filter((phone) => phone.raw.trim() !== '');
    if (filled.length !== current.length) {
      form.setValue('phones', filled);
    }
    return form.handleSubmit(onSubmit)(event);
  };

  const onSubmit = async (values: ContactInput) => {
    try {
      if (mode === 'create') {
        const created = await createContact.mutateAsync(values);
        toast.success('איש הקשר נוסף');
        navigate(`/contacts/${created.id}`);
      } else if (id) {
        await updateContact.mutateAsync({
          id,
          patch: values,
          // Optimistic concurrency: if the record changed elsewhere since the
          // form was opened, the write is refused rather than silently winning.
          baseVersion: existing?.version,
        });
        toast.success('השינויים נשמרו');
        navigate(`/contacts/${id}`);
      }
    } catch (error) {
      const message =
        error && typeof error === 'object' && 'message' in error
          ? String((error as { message: unknown }).message)
          : 'השמירה נכשלה';
      toast.error(message);
    }
  };

  if (mode === 'edit' && isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-4 md:p-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const selectedTags = form.watch('tagIds') ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 md:p-6">
      <Button asChild variant="ghost" size="sm" className="-ms-2 gap-1">
        <Link to={mode === 'edit' && id ? `/contacts/${id}` : '/contacts'}>
          <ArrowRight className="size-4" aria-hidden />
          חזרה
        </Link>
      </Button>

      <h1 className="text-xl font-semibold">
        {mode === 'create' ? 'איש קשר חדש' : `עריכת ${existing?.displayName ?? ''}`}
      </h1>

      {nameMatches.length > 0 ? (
        <Alert>
          <TriangleAlert className="size-4" />
          <AlertTitle>ייתכן שאיש הקשר כבר קיים</AlertTitle>
          <AlertDescription className="space-y-1">
            {nameMatches.map((candidate) => (
              <Link
                key={candidate.contact.id}
                to={`/contacts/${candidate.contact.id}`}
                className="block hover:underline"
              >
                {candidate.contact.displayName}
                <span className="ms-2 text-xs text-muted-foreground">
                  {candidate.reasons.join(' · ')}
                </span>
              </Link>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      <Form {...form}>
        <form onSubmit={submit} className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">טלפונים</CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  phones.append({
                    kind: 'mobile',
                    raw: '',
                    label: null,
                    isPrimary: phones.fields.length === 0,
                  })
                }
              >
                <Plus className="size-4" aria-hidden />
                הוספת מספר
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              {phones.fields.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  לא הוזנו מספרים. אפשר לשמור איש קשר גם בלי מספר טלפון.
                </p>
              ) : null}

              {phones.fields.map((field, index) => (
                <div key={field.id} className="flex items-end gap-2">
                  <FormField
                    control={form.control}
                    name={`phones.${index}.kind`}
                    render={({ field: kindField }) => (
                      <FormItem className="w-32">
                        <FormLabel className="text-xs">סוג</FormLabel>
                        <Select value={kindField.value} onValueChange={kindField.onChange}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {PHONE_KINDS.map((kind) => (
                              <SelectItem key={kind} value={kind}>
                                {PHONE_KIND_LABELS[kind]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name={`phones.${index}.raw`}
                    render={({ field: rawField }) => (
                      <FormItem className="flex-1">
                        <FormLabel className="text-xs">מספר</FormLabel>
                        <FormControl>
                          {/* Typed exactly as remembered; normalization happens
                              on save and never rewrites what was entered. */}
                          <Input
                            placeholder="054-000-0000"
                            inputMode="tel"
                            autoFocus={mode === 'create' && index === 0}
                            className={
                              phoneMatches.length > 0
                                ? 'numeric border-amber-400 focus-visible:ring-amber-300'
                                : 'numeric'
                            }
                            aria-describedby={
                              phoneMatches.length > 0 ? 'phone-duplicate-notice' : undefined
                            }
                            {...rawField}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="הסרת מספר"
                    onClick={() => phones.remove(index)}
                  >
                    <Trash2 className="size-4 text-destructive" />
                  </Button>
                </div>
              ))}

              {phoneMatches.length > 0 ? (
                <PhoneMatchNotice
                  matches={phoneMatches}
                  onDismiss={(contactId) =>
                    setDismissedPhoneMatches((current) => new Set(current).add(contactId))
                  }
                />
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">שם</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="prefix"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>תואר</FormLabel>
                    <FormControl>
                      <Input placeholder="הרב, ר', ד״ר" {...field} value={field.value ?? ''} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="displayName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>שם מלא *</FormLabel>
                    <FormControl>
                      <Input placeholder="שם האדם" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="firstName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>שם פרטי</FormLabel>
                    <FormControl>
                      <Input {...field} value={field.value ?? ''} />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="lastName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>שם משפחה</FormLabel>
                    <FormControl>
                      <Input {...field} value={field.value ?? ''} />
                    </FormControl>
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">מקום ומקצוע</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="city"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>עיר</FormLabel>
                    <FormControl>
                      <Input placeholder="ירושלים" {...field} value={field.value ?? ''} />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="country"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>מדינה</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="IL"
                        maxLength={2}
                        className="ltr-inline uppercase"
                        {...field}
                        value={field.value ?? ''}
                        onChange={(event) =>
                          field.onChange(event.target.value.toUpperCase() || null)
                        }
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="profession"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>מקצוע</FormLabel>
                    <FormControl>
                      <Input placeholder='סופר סת"ם' {...field} value={field.value ?? ''} />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="role"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>תפקיד</FormLabel>
                    <FormControl>
                      <Input placeholder="ראש ישיבה" {...field} value={field.value ?? ''} />
                    </FormControl>
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">תגיות</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-3">
                {tags.map((tag) => {
                  const checked = selectedTags.includes(tag.id);
                  return (
                    <div key={tag.id} className="flex items-center gap-1.5">
                      <Checkbox
                        id={`tag-${tag.id}`}
                        checked={checked}
                        onCheckedChange={(next) =>
                          form.setValue(
                            'tagIds',
                            next
                              ? [...selectedTags, tag.id]
                              : selectedTags.filter((candidate) => candidate !== tag.id),
                          )
                        }
                      />
                      <Label htmlFor={`tag-${tag.id}`} className="cursor-pointer font-normal">
                        {tag.name}
                      </Label>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">הערות</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField
                control={form.control}
                name="notes"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>הערה חופשית</FormLabel>
                    <FormControl>
                      <Textarea
                        rows={5}
                        placeholder="כל פרט שיעזור למצוא את האדם בעתיד — מי הכיר, מה הוא עושה, במה אפשר להיעזר בו"
                        {...field}
                        value={field.value ?? ''}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="reasonForSaving"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>נשמר בגלל</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="הסיבה שבגללה שמרנו את איש הקשר"
                        {...field}
                        value={field.value ?? ''}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="introducedBy"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>מי הכיר</FormLabel>
                    <FormControl>
                      <Input placeholder="שם הממליץ" {...field} value={field.value ?? ''} />
                    </FormControl>
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <Separator />

          <div className="flex items-center gap-2">
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {mode === 'create' ? 'הוספת איש קשר' : 'שמירת שינויים'}
            </Button>
            <Button asChild type="button" variant="ghost">
              <Link to={mode === 'edit' && id ? `/contacts/${id}` : '/contacts'}>ביטול</Link>
            </Button>
            {form.formState.errors.displayName ? (
              <Badge variant="destructive" className="ms-auto font-normal">
                יש להזין שם
              </Badge>
            ) : null}
          </div>
        </form>
      </Form>
    </div>
  );
}

/**
 * "Did you mean…?" beside the number that matched. Each existing contact is
 * shown with enough to recognise them (name, trade, city, their number) and
 * two answers: go to that contact, or carry on because it is someone else.
 */
function PhoneMatchNotice({
  matches,
  onDismiss,
}: {
  matches: DuplicateCandidate[];
  onDismiss: (contactId: string) => void;
}) {
  return (
    <div
      role="alert"
      id="phone-duplicate-notice"
      data-testid="phone-duplicate-notice"
      className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <div className="flex items-start gap-2">
        <PhoneCall className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div>
          <p className="font-medium">ייתכן שהמספר הזה כבר קיים במערכת</p>
          <p className="text-sm opacity-80">האם התכוונת ל…?</p>
        </div>
      </div>
      <ul className="space-y-2">
        {matches.map((candidate) => {
          const contact = candidate.contact;
          const details = [contact.profession, contact.city].filter(Boolean).join(' · ');
          return (
            <li
              key={contact.id}
              className="flex flex-wrap items-center gap-3 rounded-md border bg-background p-2 text-foreground"
            >
              <ContactAvatar name={contact.displayName} initials={initials(contact.displayName)} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{contact.displayName}</p>
                {details || contact.primaryPhone ? (
                  <p className="truncate text-xs text-muted-foreground">
                    {details}
                    {details && contact.primaryPhone ? ' · ' : ''}
                    {contact.primaryPhone ? (
                      <span className="ltr-inline">{contact.primaryPhone}</span>
                    ) : null}
                  </p>
                ) : null}
              </div>
              <div className="flex gap-2">
                <Button asChild size="sm">
                  <Link to={`/contacts/${contact.id}`}>כן, מעבר לאיש הקשר</Link>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`${contact.displayName} הוא אדם אחר`}
                  onClick={() => onDismiss(contact.id)}
                >
                  לא, זה אדם אחר
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
