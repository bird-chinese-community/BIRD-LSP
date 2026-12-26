(comment) @comment
[(string) (bytestring_literal)] @string
(number) @number
[(ipv4_literal) (ipv6_literal) (prefix_literal) (range_literal)
 (route_distinguisher) (mac_literal)] @number

["{" "}" "(" ")" "[" "]"] @punctuation.bracket
["," ";" ":"] @punctuation.delimiter
["." ".." "->" "=" "!=" "<" "<=" ">" ">=" "~"
 "!" "!~" "&" "|" "&&" "||" "+" "++" "-" "*" "/" "%" "?"] @operator
(phrase_operator) @operator

["include" "define" "attribute" "router" "id" "protocol" "template"
 "filter" "function" "from" "to" "table" "attrs" "thread" "group"
 "domain" "timeformat" "watchdog" "timeout" "warning" "log" "base" "route"
 "local" "role" "as" "neighbor" "range" "port" "onlink"
 "import" "export" "receive" "keep" "filtered" "limit" "action" "debug"
 "if" "then" "else" "case" "return" "where" "accept" "reject"] @keyword

[(all_clause) (none_clause) (empty_literal) "internal" "external" "dynamic" "direct"
 "multihop" "iso" "long" "short" "ms" "us"] @constant.builtin
[(bool_literal) "off"] @boolean

; Put structural roles after the default style for user-defined names.
(identifier) @variable
((identifier) @constant
  (#match? @constant "^[A-Z][A-Z0-9_]*$"))

(define_declaration name: (identifier) @constant)
(attribute_declaration name: (identifier) @property)
(attribute_type (identifier) @type)
(attribute_type ["enum" "set"] @type)
(local_declaration name: (identifier) @variable)
(flow_literal family: ["flow4" "flow6"] @type)
[(table_type) (channel_type) (protocol_variant)] @type
(table_declaration table_type: "routing" @type)
(mpls_domain_declaration "mpls" @type)
(protocol_declaration protocol_type: (identifier) @type)
(template_declaration template_type: (identifier) @type)
(protocol_declaration name: (identifier) @module)
(template_declaration name: (identifier) @module)
(protocol_declaration from_template: (identifier) @module)
(template_declaration from_template: (identifier) @module)
(table_declaration name: (identifier) @module)
(channel_table_statement table_name: (identifier) @module)
(thread_group_declaration name: (identifier) @module)
(mpls_domain_declaration name: (identifier) @module)
(local_role_statement role: (identifier) @constant.builtin)
(channel_limit_statement limit_action: (identifier) @constant.builtin)

(filter_declaration name: (identifier) @function)
(filter_name_clause filter_name: (identifier) @function)
(function_declaration name: (identifier) @function)
(function_call name: [(identifier) "defined"] @function)
(member_expression member: (identifier) @property)
([
  (member_expression object: (identifier) @attribute)
  (expression_atom (identifier) @attribute)
  (phrase_clause (identifier) @attribute)
 ]
  (#match? @attribute "^(net|source|dest|gw|proto|preference|evpn_esi|bgp_(path|community|large_community|ext_community|local_pref|med|next_hop|origin|otc))$"))
(parameter_list (identifier) @variable.parameter)
([
  (parameter_list (identifier) @type)
  (function_declaration body: (block (expression_statement (phrase_clause . (identifier) @type . (identifier)))))
  (filter_declaration body: (block (expression_statement (phrase_clause . (identifier) @type . (identifier)))))
  (filter_block_clause (block (expression_statement (phrase_clause . (identifier) @type . (identifier)))))
 ]
  (#any-of? @type "int" "bool" "ip" "prefix" "string" "bgppath"
    "pair" "quad" "ec" "lc" "clist" "eclist" "lclist" "set" "bytes" "rd"
    "bytestring" "bgpmask" "mac" "route" "enum"))
((expression_statement (phrase_clause . (identifier) . (identifier) @type . (identifier)))
  (#eq? @type "set"))
(return_annotation (identifier) @type)
(return_annotation ["enum" "set"] @type)

((case_statement body: (block (expression_statement (phrase_clause (identifier) @keyword))))
  (#any-of? @keyword "else" "if" "then" "case" "return" "accept" "reject" "error" "print" "printn"))

; In a FlowSpec value, proto names a component and dst can take an offset.
(flow_component name: (identifier) @keyword)
((flow_component value: (phrase_clause (identifier) @keyword))
  (#any-of? @keyword "header" "flags" "type" "code" "offset"))
((flow_component value: (phrase_clause (identifier) @constant.builtin))
  (#any-of? @constant.builtin "dont_fragment" "is_fragment" "first_fragment" "last_fragment"))
((expression_statement (phrase_clause . (identifier) @keyword . (flow_literal)))
  (#eq? @keyword "route"))

; Protocol clauses can contain operators outside filter expressions.
((raw_token) @operator
  (#any-of? @operator "=" "!=" "<" "<=" ">" ">=" "~" "!~" "!" "&" "|" "&&" "||" "+" "-" "*" "/"))
([
  (phrase_clause (identifier) @boolean)
  (expression_atom (identifier) @boolean)
  (channel_keep_filtered_statement switch_value: (identifier) @boolean)
 ]
  (#any-of? @boolean "on" "off" "yes" "no" "true" "false"))

((expression_statement (phrase_clause . (identifier) @keyword))
  (#any-of? @keyword "area" "interface" "cost" "threads" "default"))
([
  (protocol_declaration body: (block (expression_statement (phrase_clause . (identifier) @keyword))))
  (template_declaration body: (block (expression_statement (phrase_clause . (identifier) @keyword))))
 ]
  (#any-of? @keyword "host" "prefix"))
((expression_statement
    (phrase_clause . (identifier) @keyword . (identifier) @keyword))
  (#any-of? @keyword "ignore" "otc"))
((expression_statement
    (phrase_clause . (identifier) @keyword . (identifier) @keyword . (identifier) @module))
  (#any-of? @keyword "thread" "group"))
