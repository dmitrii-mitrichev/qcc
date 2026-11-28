; Definitions the upstream tags queries of JavaScript and TypeScript leave out.

(type_alias_declaration name: (type_identifier) @name) @definition.type

(enum_declaration name: (identifier) @name) @definition.enum

(public_field_definition name: (property_identifier) @name) @definition.field

; The members of an interface or an object type given a name, not those of every
; object type written inline (a function's parameters).
(interface_body (property_signature name: (property_identifier) @name) @definition.property)

(type_alias_declaration
  value: (object_type (property_signature name: (property_identifier) @name) @definition.property))
