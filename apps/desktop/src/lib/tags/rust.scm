; Definitions the upstream tags query of Rust leaves out, and the impl blocks that
; hold methods, for the outline (an `impl` is not a definition to jump to).

(const_item name: (identifier) @name) @definition.constant

(static_item name: (identifier) @name) @definition.static

(enum_variant name: (identifier) @name) @definition.variant

(field_declaration name: (field_identifier) @name) @definition.field

(function_signature_item name: (identifier) @name) @definition.method

(associated_type name: (type_identifier) @name) @definition.type

(impl_item type: (_) @name) @definition.impl
