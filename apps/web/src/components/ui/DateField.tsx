import { useContext, useId } from 'react';
import { SmartDatePicker, type SmartDatePickerProps } from './SmartFormControls';
import { FormEdited, WorkflowErrors } from './form-validation';

export function DateField({
  name,
  required,
  ...props
}: SmartDatePickerProps & { name: string; required?: boolean }) {
  const errors = useContext(WorkflowErrors);
  const edited = useContext(FormEdited);
  const id = useId();
  return (
    <div className="workflow-field min-w-0" data-invalid={!!errors[name] || undefined}>
      <input type="hidden" name={name} value={props.value} readOnly />
      <SmartDatePicker
        {...props}
        id={id}
        onChange={(value) => {
          props.onChange(value);
          edited?.(name);
        }}
        fieldRequired={required}
        error={errors[name] ?? props.error}
      />
    </div>
  );
}
