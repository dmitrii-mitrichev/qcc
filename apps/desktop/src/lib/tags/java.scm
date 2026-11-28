; Definitions the upstream tags query of Java leaves out.

(enum_declaration name: (identifier) @name) @definition.enum

(record_declaration name: (identifier) @name) @definition.record

(annotation_type_declaration name: (identifier) @name) @definition.interface

(enum_constant name: (identifier) @name) @definition.constant

(field_declaration declarator: (variable_declarator name: (identifier) @name)) @definition.field

(constructor_declaration name: (identifier) @name) @definition.constructor
