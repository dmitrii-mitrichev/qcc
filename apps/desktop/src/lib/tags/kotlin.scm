; The definitions of a Kotlin file: tree-sitter-kotlin ships no tags query. Written
; against @tree-sitter-grammars/tree-sitter-kotlin (the fwcd grammar).

(class_declaration name: (identifier) @name) @definition.class

(object_declaration name: (identifier) @name) @definition.object

(companion_object name: (identifier) @name) @definition.object

(function_declaration name: (identifier) @name) @definition.function

(type_alias type: (identifier) @name) @definition.type

(enum_entry (identifier) @name) @definition.constant

; Properties of a file or a class; those inside a function are its locals.
(source_file (property_declaration (variable_declaration (identifier) @name)) @definition.property)

(class_body (property_declaration (variable_declaration (identifier) @name)) @definition.property)

(class_parameter ["val" "var"] (identifier) @name) @definition.property
