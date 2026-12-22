// The fields of the add and edit form (ideas-screens design 6.4, mockup d-add): the name, the kind
// chips and one control per field the kind shows. It holds no form state of its own; the route owns
// a FormState and passes it in with the dispatch and the errors. Time of day and day type are never
// drawn (design 14.1). Save, discard and delete live in the route and FormScreen; link and notes are
// one collapsed row (LinkNotes).

import { useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { View, type HostInstance } from 'react-native';
import { FIELD_SPECS, LIMITS } from '@buridan/core';
import type { FieldName, FieldValue, Kind } from '@buridan/core';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { TextField } from '../../ui/TextField';
import { COPY } from '../copy';
import { displayValue, KIND_LABEL } from '../display';
import { displayedValue, visibleFields } from '../form-model';
import type { FormAction, FormErrors, FormState } from '../form-model';
import { LinkNotes } from './LinkNotes';

const KIND_ORDER: readonly Kind[] = ['eat', 'do', 'watch', 'chore'];
// Chips are at least this tall on both platforms (design 7, Q8), above the 44 pt iOS minimum.
const CHIP_HEIGHT = 48;
// Show the count once the name is within this many code points of the limit, and always past it.
const COUNT_FROM = LIMITS.name - 20;

const FIELD_LABELS: Partial<Record<FieldName, string>> = {
  ...COPY.extra.fieldLabel,
  how: COPY.form.sections.how,
  cost: COPY.form.sections.cost,
  cuisine: COPY.form.sections.cuisine,
};

/** The label of a field, from COPY. Enum groups and text fields use the same words. */
export function fieldLabel(field: FieldName): string {
  return FIELD_LABELS[field] ?? field;
}

function addLabel(field: FieldName): string {
  return field === 'cuisine' ? COPY.form.addCuisine : COPY.extra.addGenre;
}

function codePointCount(text: string): number {
  return Array.from(text).length;
}

function FieldHeading(p: { children: string }): ReactElement {
  // The group container is not an accessibility element (that would hide its chips), so VoiceOver
  // and TalkBack never read its label. This heading is what announces the field name, before the chips.
  return (
    <AppText
      variant="small"
      style={{ fontFamily: fontFamilies.bodyBold }}
      accessibilityRole="header"
    >
      {p.children}
    </AppText>
  );
}

function ChipRow(p: {
  label: string;
  radio: boolean;
  testID?: string;
  children: ReactNode;
}): ReactElement {
  const theme = useTheme();
  return (
    <View
      testID={p.testID}
      accessibilityRole={p.radio ? 'radiogroup' : undefined}
      accessibilityLabel={p.label}
      style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
    >
      {p.children}
    </View>
  );
}

function EnumField(p: {
  field: FieldName;
  state: FormState;
  dispatch: (a: FormAction) => void;
  readOnly: boolean;
}): ReactElement | null {
  const spec = FIELD_SPECS[p.field];
  const theme = useTheme();
  if (spec.type !== 'enum') return null;
  const label = fieldLabel(p.field);
  const current = displayedValue(p.state, p.field);
  return (
    <View style={{ gap: theme.space[2] }}>
      <FieldHeading>{label}</FieldHeading>
      <ChipRow label={label} radio testID={`field-${p.field}`}>
        {(spec.values as readonly string[]).map((value) => (
          <Chip
            key={value}
            role="radio"
            label={displayValue(p.field, value) ?? value}
            selected={current === value}
            disabled={p.readOnly}
            minHeight={CHIP_HEIGHT}
            onPress={() => p.dispatch({ type: 'field', field: p.field, value })}
            testID={`field-${p.field}-${value}`}
          />
        ))}
      </ChipRow>
    </View>
  );
}

// Cuisine and genre: an Add chip opens the input; a value shows as a selected chip that opens it again.
function TextChoiceField(p: {
  field: FieldName;
  state: FormState;
  dispatch: (a: FormAction) => void;
  error: string | undefined;
  readOnly: boolean;
}): ReactElement {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const label = fieldLabel(p.field);
  const value: FieldValue = displayedValue(p.state, p.field);
  const text = value ?? '';
  if (open || p.error !== undefined) {
    return (
      <TextField
        label={label}
        value={text}
        onChangeText={(t) => p.dispatch({ type: 'field', field: p.field, value: t })}
        error={p.error}
        readOnly={p.readOnly}
        autoFocus={!p.readOnly}
        testID={`field-${p.field}-input`}
      />
    );
  }
  return (
    <View style={{ gap: theme.space[2] }}>
      <FieldHeading>{label}</FieldHeading>
      <ChipRow label={label} radio={false} testID={`field-${p.field}`}>
        {text.trim() !== '' ? (
          <Chip
            role="button"
            label={text}
            selected
            disabled={p.readOnly}
            minHeight={CHIP_HEIGHT}
            onPress={() => setOpen(true)}
            testID={`field-${p.field}-value`}
          />
        ) : (
          <Chip
            role="button"
            label={addLabel(p.field)}
            icon="plus"
            dashed
            disabled={p.readOnly}
            minHeight={CHIP_HEIGHT}
            onPress={() => setOpen(true)}
            testID={`field-${p.field}-add`}
          />
        )}
      </ChipRow>
    </View>
  );
}

export type FormFieldsProps = {
  state: FormState;
  dispatch: (a: FormAction) => void;
  errors: FormErrors;
  /** The labels on the idea as words, for the labels row. */
  labelsSummary?: string;
  /** Opens the label picker. The labels row is drawn only when this is given. */
  onOpenLabels?: () => void;
  /** The Edit labels button's node, so focus can come back to it when the picker closes. */
  labelsButtonRef?: Ref<HostInstance>;
  /** The labels cannot change (a read-only copy). */
  labelsDisabled?: boolean;
  /** Every field shows its text and takes no input (a read-only copy). */
  readOnly?: boolean;
};

export function FormFields({
  state,
  dispatch,
  errors,
  labelsSummary,
  onOpenLabels,
  labelsButtonRef,
  labelsDisabled = false,
  readOnly = false,
}: FormFieldsProps): ReactElement {
  const theme = useTheme();
  const { colors } = theme;
  const count = codePointCount(state.name);
  const over = count > LIMITS.name;
  const editing = state.mode === 'edit';
  return (
    <View testID="form-fields" style={{ flexDirection: 'column', gap: theme.space[5] }}>
      <View style={{ gap: theme.space[2] }}>
        {/* No maxLength: a paste past the limit is kept and the error says what to do (Q3, Q5). */}
        <TextField
          label={COPY.form.sections.name}
          value={state.name}
          onChangeText={(value) => dispatch({ type: 'name', value })}
          error={errors.name}
          multiline
          compact
          // A new idea opens on the name; an existing one does not, so the keyboard stays down and the
          // Delete button is in reach.
          autoFocus={!readOnly && !editing}
          readOnly={readOnly}
          testID="name-input"
        />
        {count >= COUNT_FROM ? (
          <AppText
            testID="name-count"
            variant="caption"
            tone="ink2"
            style={over ? { color: colors.cut, fontFamily: fontFamilies.bodySemi } : undefined}
          >
            {COPY.extra.nameCount(count, LIMITS.name)}
          </AppText>
        ) : null}
      </View>

      <View style={{ gap: theme.space[2] }}>
        <FieldHeading>{COPY.form.sections.kind}</FieldHeading>
        {editing ? (
          // The kind of a saved idea cannot change here; "Change kind" is a separate action.
          <ChipRow label={COPY.form.sections.kind} radio={false} testID="kind-group">
            <Chip role="text" label={KIND_LABEL[state.kind]} testID="kind-fixed" />
          </ChipRow>
        ) : (
          <ChipRow label={COPY.form.sections.kind} radio testID="kind-group">
            {KIND_ORDER.map((kind) => (
              <Chip
                key={kind}
                role="radio"
                label={KIND_LABEL[kind]}
                selected={state.kind === kind}
                disabled={readOnly}
                minHeight={CHIP_HEIGHT}
                onPress={() => dispatch({ type: 'kind', kind })}
                testID={`kind-${kind}`}
              />
            ))}
          </ChipRow>
        )}
        {state.kindSource === 'guess' ? (
          <AppText variant="caption" tone="ink2" testID="kind-hint">
            {COPY.form.kindHint}
          </AppText>
        ) : null}
      </View>

      {visibleFields(state).map((field) =>
        FIELD_SPECS[field].type === 'enum' ? (
          <EnumField
            key={`${state.kind}-${field}`}
            field={field}
            state={state}
            dispatch={dispatch}
            readOnly={readOnly}
          />
        ) : (
          <TextChoiceField
            key={`${state.kind}-${field}`}
            field={field}
            state={state}
            dispatch={dispatch}
            error={errors[field]}
            readOnly={readOnly}
          />
        ),
      )}

      {onOpenLabels !== undefined ? (
        <View style={{ gap: theme.space[2] }}>
          <FieldHeading>{COPY.form.sections.labels}</FieldHeading>
          <AppText tone="ink2" testID="labels-summary">
            {labelsSummary ?? COPY.extra.noLabels}
          </AppText>
          <Button
            label={COPY.extra.editLabels}
            variant="secondary"
            disabled={labelsDisabled}
            onPress={onOpenLabels}
            buttonRef={labelsButtonRef}
            testID="labels-edit"
          />
        </View>
      ) : null}

      <LinkNotes
        link={state.link}
        notes={state.notes}
        linkError={errors.link}
        notesError={errors.notes}
        onLink={(value) => dispatch({ type: 'link', value })}
        onNotes={(value) => dispatch({ type: 'notes', value })}
        readOnly={readOnly}
      />
    </View>
  );
}
