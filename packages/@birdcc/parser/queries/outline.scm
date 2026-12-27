(define_declaration "define" @context name: (identifier) @name) @item
(attribute_declaration "attribute" @context name: (identifier) @name) @item
(table_declaration "table" @context name: (identifier) @name) @item
(thread_group_declaration "thread" @context "group" @context name: (identifier) @name) @item
(mpls_domain_declaration "mpls" @context "domain" @context name: (identifier) @name) @item

(protocol_declaration
  "protocol" @context
  protocol_type: (identifier) @context
  protocol_variant: (protocol_variant)? @context
  name: (identifier) @name) @item

(protocol_declaration
  !name
  "protocol" @context
  protocol_type: (identifier) @name) @item

(template_declaration
  "template" @context
  template_type: (identifier) @context
  name: (identifier) @name) @item

(filter_declaration "filter" @context name: (identifier) @name) @item
(function_declaration "function" @context name: (identifier) @name) @item
