; Definitions the upstream tags query of JavaScript leaves out, for JavaScript and
; TypeScript alike: constants and variables at the top of a module (a function in
; one is upstream's already).

(program (lexical_declaration (variable_declarator name: (identifier) @name) @definition.constant))

(program (variable_declaration (variable_declarator name: (identifier) @name) @definition.variable))

(program (export_statement (lexical_declaration (variable_declarator name: (identifier) @name) @definition.constant)))
