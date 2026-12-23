import { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";

/** Label + control pair used across mission/org forms. */
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label>
      {label}
      {children}
    </label>
  );
}

export function TextInput(props: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const { label, ...rest } = props;
  return (
    <Field label={label}>
      <input {...rest} />
    </Field>
  );
}

export function TextArea(props: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { label, ...rest } = props;
  return (
    <Field label={label}>
      <textarea {...rest} />
    </Field>
  );
}
