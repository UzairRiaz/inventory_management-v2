import React, { useId, useState } from 'react';
import { METHODS, roundQuantity } from '../utils/format';
import { Icon } from './Icon';

/** Label, input and hint. The input is passed as a child and gets the label's id. */
export function Field({ label, hint, children }) {
  const id = useId();
  return (
    <div className="field">
      <div className="field-top">
        <label htmlFor={id}>{label}</label>
        {hint ? <span className="hint">{hint}</span> : null}
      </div>
      {React.isValidElement(children) ? React.cloneElement(children, { id }) : children}
    </div>
  );
}

export function TextInput({ value, onChange, ...props }) {
  return <input className="input" value={value} onChange={(event) => onChange(event.target.value)} {...props} />;
}

/** Keeps digits and one decimal point, so the value is always a usable number. */
const cleanNumber = (text) => text.replace(/,/g, '').replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');

export function NumberInput({ value, onChange, prefix, ...props }) {
  const input = (
    <input
      className="input"
      inputMode="decimal"
      autoComplete="off"
      value={value}
      onChange={(event) => onChange(cleanNumber(event.target.value))}
      {...props}
    />
  );
  return prefix ? <span className="input-prefix"><span>{prefix}</span>{input}</span> : input;
}

export const MoneyInput = (props) => <NumberInput prefix="Rs" placeholder="0" {...props} />;

export function PasswordInput(props) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="input-suffix">
      <TextInput type={visible ? 'text' : 'password'} autoCapitalize="none" {...props} />
      <button type="button" onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
    </span>
  );
}

export function SelectInput({ value, onChange, options, placeholder, ...props }) {
  return (
    <select className="input" value={value} onChange={(event) => onChange(event.target.value)} {...props}>
      {placeholder ? <option value="" disabled>{placeholder}</option> : null}
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  );
}

/** A few choices shown side by side instead of a dropdown. */
export function Choice({ label, value, onChange, options }) {
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Cash, bank or mobile wallet. */
export function MethodField({ value, onChange }) {
  return (
    <div className="field">
      <div className="field-label">Paid with</div>
      <Choice label="Paid with" value={value} onChange={onChange} options={METHODS} />
    </div>
  );
}

/** Filters above a list. */
export function Chips({ label, value, onChange, options }) {
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder, autoFocus }) {
  return (
    <div className="search">
      <Icon name="search" size={20} />
      <input
        className="input"
        type="search"
        enterKeyHint="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
      />
    </div>
  );
}

/** Quantity with − and +. Pressing − at 1 or less gives the number 0, which removes the line. */
export function Stepper({ label, value, onChange, max }) {
  const quantity = Number(value || 0);
  return (
    <div className="stepper">
      <button type="button" aria-label={`One less ${label}`} disabled={quantity <= 0} onClick={() => onChange(quantity > 1 ? roundQuantity(quantity - 1) : 0)}>
        <Icon name="minus" size={18} />
      </button>
      <NumberInput value={value} onChange={onChange} aria-label={`Quantity of ${label}`} onFocus={(event) => event.target.select()} />
      <button type="button" aria-label={`One more ${label}`} disabled={max !== undefined && quantity + 1 > max} onClick={() => onChange(roundQuantity(quantity + 1))}>
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}

/** A form row that opens a picker. */
export function PickerButton({ id, value, placeholder, detail, onClick }) {
  return (
    <button type="button" id={id} className={`input picker${value ? '' : ' empty-value'}`} onClick={onClick}>
      <span>{value || placeholder}{detail ? <small>{detail}</small> : null}</span>
      <Icon name="next" size={18} />
    </button>
  );
}
