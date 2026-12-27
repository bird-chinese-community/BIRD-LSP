const commaSep1 = (rule) => seq(rule, repeat(seq(",", rule)));

// conf/confbase.Y lists operators from lowest to highest precedence.
// Both versions group AND and OR at one level. BIRD 3 adds bitwise operators.
const binaryLevels = [
  ["||", "&&"],
  ["~", "!~", "=", "!=", "<", ">", "<=", ">="],
  ["&", "|"],
  ["+", "-", "++"],
  ["*", "/"],
];

// Start with a dotted address or a colon so a member like bgp_path.len
// and the division that follows it remain separate tokens in expressions.
const prefixStart = /([0-9]+\.[0-9.]+|[0-9A-Fa-f]*:[0-9A-Fa-f:.]+)\//;
const tokenPart = /[^{}\s"';#,()\x5b\x5d]+/;

export default grammar({
  name: "bird",

  extras: ($) => [/\s/, $.comment],

  word: ($) => $.identifier,
  inline: ($) => [$._symbol],

  conflicts: ($) => [[$.comma_block, $.phrase_clause]],

  rules: {
    // Entry: keep top-level declarations explicit so downstream AST extraction stays stable.
    source_file: ($) => repeat($._top_level_item),

    _top_level_item: ($) =>
      choice(
        $.include_declaration,
        $.define_declaration,
        $.router_id_declaration,
        $.attribute_declaration,
        $.table_declaration,
        $.mpls_domain_declaration,
        $.thread_group_declaration,
        $.timeformat_iso_statement,
        $.cli_timeformat_iso_statement,
        $.timeformat_statement,
        $.watchdog_statement,
        $.protocol_declaration,
        $.template_declaration,
        $.filter_declaration,
        $.function_declaration,
        $.log_statement,
        $.top_level_statement,
      ),

    comment: () =>
      token(choice(seq("#", /.*/), seq("/*", /[^*]*\*+([^/*][^*]*\*+)*/, "/"))),

    string: () =>
      token(
        choice(
          seq('"', repeat(choice(/[^"\\\n]+/, /\\./)), '"'),
          seq("'", repeat(choice(/[^'\\\n]+/, /\\./)), "'"),
        ),
      ),

    identifier: () => /[A-Za-z_][A-Za-z0-9_-]*/,
    number: () => /[0-9][0-9A-Za-z_]*/,
    _symbol: ($) =>
      choice(
        $.identifier,
        alias(token(prec(1, /'[A-Za-z0-9_.:-]+'/)), $.identifier),
      ),
    ipv4_literal: () => token(/[0-9]{1,3}(\.[0-9]{1,3}){3}/),
    // Share lexical precedence so the longest match wins, as in conf/cf-lex.l.
    route_distinguisher: () =>
      token(prec(2, /([02]:)?[0-9]+:[0-9]+|[0-9]+(\.[0-9]+){3}:[0-9]+/)),
    mac_literal: () => token(prec(2, /[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}/)),
    bytestring_literal: () =>
      token(
        prec(
          2,
          choice(
            /hex:(([0-9a-fA-F]{2})*|[0-9a-fA-F]{2}(:[0-9a-fA-F]{2})*)/,
            /[0-9a-fA-F]{20}([0-9a-fA-F]{2})*|[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){8}(:[0-9a-fA-F]{2})+/,
          ),
        ),
      ),
    ipv6_literal: () =>
      token(
        prec(
          2,
          /([0-9A-Fa-f]*::|([0-9A-Fa-f]*:){3})[0-9A-Fa-f:]*((\.[0-9]+){3})?/,
        ),
      ),
    ip_literal: ($) => choice($.ipv4_literal, $.ipv6_literal),
    _network_literal: ($) =>
      choice(
        $.route_distinguisher,
        $.mac_literal,
        $.bytestring_literal,
        $.ip_literal,
        $.prefix_literal,
      ),
    prefix_literal: () =>
      token(
        prec(
          3,
          seq(prefixStart, /[0-9]{1,3}([+-]|\{[0-9]{1,3},[0-9]{1,3}\})?/),
        ),
      ),
    // Keep invalid addresses in sets and definitions intact for the linter.
    prefix_candidate: () => token(prec(1, seq(tokenPart, "/", tokenPart))),
    range_literal: () => token(prec(2, /[0-9A-Za-z_.:-]+\.\.[0-9A-Za-z_.:-]+/)),
    empty_literal: () =>
      token(
        choice(
          /\+\s*empty\s*\+/,
          /-\s*empty\s*-/,
          /-\s*-\s*empty\s*-\s*-/,
          /-\s*-\s*-\s*empty\s*-\s*-\s*-/,
        ),
      ),

    // Recover one word or character at a time without consuming closing delimiters.
    raw_token: () =>
      token(prec(-1, /[A-Za-z_][A-Za-z0-9_-]*|[^{}\s"';#,()\x5b\x5d]/)),

    // Top-level declarations
    include_declaration: ($) =>
      seq("include", optional(field("path", $.string)), ";"),

    define_declaration: ($) =>
      choice(
        seq(
          "define",
          field("name", $._symbol),
          optional(
            seq(
              "=",
              repeat1(
                choice(
                  $.string,
                  $.number,
                  $._network_literal,
                  $.empty_literal,
                  $.prefix_candidate,
                  $.set_literal,
                  alias($._group, $.expression_atom),
                  $.flow_literal,
                  $.identifier,
                  $.raw_token,
                  $.block,
                ),
              ),
            ),
          ),
          ";",
        ),
        seq("define", ";"),
      ),

    router_id_declaration: ($) =>
      seq("router", "id", optional(field("value", $.router_id_value)), ";"),

    router_id_value: ($) =>
      choice(
        $.router_id_from_clause,
        $.ipv4_literal,
        $.number,
        $.identifier,
        $.raw_token,
      ),

    router_id_from_clause: ($) =>
      seq(
        "from",
        field(
          "from_source",
          choice("routing", "dynamic", $.string, $.identifier),
        ),
      ),

    attribute_declaration: ($) =>
      seq(
        "attribute",
        field("attribute_type", $.attribute_type),
        field("name", $.identifier),
        ";",
      ),

    attribute_type: ($) => seq(optional("enum"), $.identifier, optional("set")),

    table_declaration: ($) =>
      choice(
        seq(
          field("table_type", "routing"),
          "table",
          optional(field("name", $.identifier)),
          optional(field("attrs", $.table_attrs)),
          ";",
        ),
        seq(
          field("table_type", $.table_type),
          "table",
          optional(field("name", $.identifier)),
          optional(field("attrs", $.table_attrs)),
          ";",
        ),
        seq(
          "table",
          field("name", $.identifier),
          field("body", $.block),
          optional(";"),
        ),
        seq("table", ";"),
      ),

    table_type: () =>
      choice(
        "ipv4",
        "ipv6",
        "ipv4-mpls",
        "ipv6-mpls",
        "vpn4",
        "vpn6",
        "vpn4-mpls",
        "vpn6-mpls",
        "roa4",
        "roa6",
        "aspa",
        "mpls",
        "eth",
        "evpn",
        "neighbor",
        "ipv6-sadr",
        seq("ipv6", "sadr"),
        "flow4",
        "flow6",
      ),

    table_attrs: ($) =>
      seq(
        "attrs",
        choice(
          $.identifier,
          seq("(", commaSep1(choice($.identifier, $.raw_token)), ")"),
          seq(
            "{",
            repeat(
              choice($.identifier, $.raw_token, $.number, $.string, ",", ";"),
            ),
            "}",
          ),
        ),
      ),

    mpls_domain_declaration: ($) =>
      choice(
        seq("mpls", "domain", optional(field("name", $.identifier)), ";"),
        seq(
          "mpls",
          "domain",
          optional(field("name", $.identifier)),
          field("body", $.block),
          optional(";"),
        ),
      ),

    timeformat_statement: ($) =>
      seq(
        "timeformat",
        field("scope", choice("route", "protocol", "base", "log")),
        field("format", $.string),
        optional(
          seq(
            field("limit", choice($.number, $.identifier, $.raw_token)),
            field("fallback_format", $.string),
          ),
        ),
        ";",
      ),

    watchdog_statement: ($) =>
      seq(
        "watchdog",
        field("option", choice("warning", "timeout")),
        repeat1(choice($.number, $.identifier, $.raw_token)),
        ";",
      ),

    thread_group_declaration: ($) =>
      seq(
        "thread",
        "group",
        field("name", $.identifier),
        field("body", $.block),
        optional(";"),
      ),

    timeformat_iso_statement: () =>
      seq(
        "timeformat",
        field("scope", choice("route", "protocol", "base", "log")),
        field("format", "iso"),
        field("iso_style", choice("long", "short")),
        optional(field("precision", choice("ms", "us"))),
        ";",
      ),

    cli_timeformat_iso_statement: () =>
      seq(
        "timeformat",
        field("format", "iso"),
        field("iso_style", choice("long", "short")),
        optional(field("precision", choice("ms", "us"))),
        ";",
      ),

    protocol_declaration: ($) =>
      choice(
        prec(
          1,
          seq(
            "protocol",
            field("protocol_type", $.identifier),
            field("body", $.block),
            optional(";"),
          ),
        ),
        prec(
          2,
          seq(
            "protocol",
            field("protocol_type", $.identifier),
            field("protocol_variant", $.protocol_variant),
            field("name", $.identifier),
            optional(seq("from", field("from_template", $.identifier))),
            field("body", $.block),
            optional(";"),
          ),
        ),
        prec(
          2,
          seq(
            "protocol",
            field("protocol_type", $.identifier),
            field("name", $.identifier),
            optional(seq("from", field("from_template", $.identifier))),
            field("body", $.block),
            optional(";"),
          ),
        ),
      ),

    protocol_variant: () => choice(token(prec(1, /v[0-9]+/)), "ng"),

    template_declaration: ($) =>
      choice(
        prec(
          1,
          seq(
            "template",
            field("template_type", $.identifier),
            field("body", $.block),
            optional(";"),
          ),
        ),
        prec(
          2,
          seq(
            "template",
            field("template_type", $.identifier),
            field("name", $.identifier),
            optional(seq("from", field("from_template", $.identifier))),
            field("body", $.block),
            optional(";"),
          ),
        ),
      ),

    filter_declaration: ($) =>
      choice(
        prec(1, seq("filter", field("body", $.block), optional(";"))),
        prec(
          2,
          seq(
            "filter",
            field("name", $._symbol),
            repeat($.local_declaration),
            field("body", $.block),
            optional(";"),
          ),
        ),
      ),

    function_declaration: ($) =>
      choice(
        prec(
          1,
          seq(
            "function",
            optional($.parameter_list),
            optional($.return_annotation),
            field("body", $.block),
            optional(";"),
          ),
        ),
        prec(
          2,
          seq(
            "function",
            field("name", $._symbol),
            optional($.parameter_list),
            optional($.return_annotation),
            repeat($.local_declaration),
            field("body", $.block),
            optional(";"),
          ),
        ),
      ),

    log_statement: ($) =>
      seq(
        "log",
        repeat1(choice($.identifier, $.string, $.number, $.raw_token)),
        optional(field("body", $.log_block)),
        ";",
      ),

    log_block: ($) =>
      seq("{", repeat(seq(choice($.identifier, $.number), optional(","))), "}"),

    parameter_list: ($) =>
      seq(
        "(",
        optional(
          repeat1(
            choice(
              $.identifier,
              $.string,
              $.number,
              $.ip_literal,
              $.prefix_literal,
              $.raw_token,
              ",",
              ";",
            ),
          ),
        ),
        ")",
      ),

    return_annotation: ($) =>
      seq("->", optional("enum"), $.identifier, optional("set")),

    local_declaration: ($) =>
      seq(field("type", $.attribute_type), field("name", $._symbol), ";"),

    top_level_statement: ($) =>
      prec(
        -1,
        seq(
          repeat1(choice($._statement_atom, ",")),
          optional(field("body", choice($.block, $.comma_block))),
          ";",
        ),
      ),

    // Block is intentionally permissive for error recovery (missing brace / incomplete header).
    block: ($) => seq("{", repeat($._block_item), "}"),

    comma_block: ($) =>
      seq(
        "{",
        repeat1($._statement_atom),
        repeat(seq(",", repeat1($._statement_atom))),
        "}",
      ),

    _block_item: ($) =>
      choice(
        $.local_role_statement,
        $.local_as_statement,
        $.neighbor_statement,
        $.channel_keep_filtered_statement,
        $.channel_limit_statement,
        $.import_statement,
        $.export_statement,
        $.channel_statement,
        $.if_statement,
        $.accept_option_statement,
        $.accept_statement,
        $.reject_statement,
        $.return_statement,
        $.case_statement,
        $.expression_statement,
        $.block,
        ";",
      ),

    // Protocol common statements used by linter rules.
    local_as_statement: ($) =>
      seq(
        "local",
        optional(
          seq(
            field(
              "local_address",
              choice($.ip_literal, $.identifier, $.string, $.raw_token),
            ),
            optional(
              seq(
                "port",
                field(
                  "local_port",
                  choice($.number, $.identifier, $.raw_token),
                ),
              ),
            ),
          ),
        ),
        "as",
        field("asn", choice($.number, $.identifier, $.raw_token)),
        ";",
      ),

    local_role_statement: ($) =>
      seq(
        "local",
        "role",
        field("role", choice($.identifier, $.raw_token)),
        ";",
      ),

    neighbor_as_clause: ($) =>
      seq("as", field("asn", choice($.number, $.identifier, $.raw_token))),

    neighbor_port_clause: ($) =>
      seq("port", field("port", choice($.number, $.identifier, $.raw_token))),

    neighbor_peer_type_clause: () =>
      field("peer_type", choice("internal", "external")),

    neighbor_onlink_clause: () => field("onlink", "onlink"),

    neighbor_option: ($) =>
      choice(
        $.neighbor_as_clause,
        $.neighbor_port_clause,
        $.neighbor_peer_type_clause,
        $.neighbor_onlink_clause,
      ),

    neighbor_statement: ($) =>
      seq(
        "neighbor",
        optional("range"),
        optional(
          field(
            "address",
            choice(
              $.prefix_literal,
              $.ip_literal,
              $.number,
              $.identifier,
              $.string,
              $.raw_token,
            ),
          ),
        ),
        optional(
          seq(
            "%",
            field("interface", choice($.identifier, $.string, $.raw_token)),
          ),
        ),
        repeat($.neighbor_option),
        ";",
      ),

    channel_statement: ($) =>
      choice(
        prec(
          2,
          seq(
            field("channel_type", $.channel_type),
            field("body", $.channel_block),
            ";",
          ),
        ),
        prec(
          1,
          seq(
            field("channel_type", $.channel_type),
            field("body", $.channel_block),
          ),
        ),
        seq(field("channel_type", $.channel_type), ";"),
      ),

    channel_type: () =>
      choice(
        "ipv4",
        "ipv6",
        seq(
          choice("ipv4", "ipv6", "vpn4", "vpn6"),
          choice("multicast", "mpls"),
        ),
        "ipv4-mpls",
        "ipv6-mpls",
        "vpn4",
        "vpn6",
        "vpn4-mpls",
        "vpn6-mpls",
        "roa4",
        "roa6",
        "ipv6-sadr",
        seq("ipv6", "sadr"),
        "flow4",
        "flow6",
        "eth",
        "evpn",
        "aspa",
        "neighbors",
        "mpls",
      ),

    channel_block: ($) => seq("{", repeat($._channel_item), "}"),

    _channel_item: ($) =>
      choice(
        $.channel_table_statement,
        $.channel_keep_filtered_statement,
        $.channel_limit_statement,
        $.import_statement,
        $.export_statement,
        $.channel_debug_statement,
        $.if_statement,
        $.accept_statement,
        $.reject_statement,
        $.return_statement,
        $.case_statement,
        $.expression_statement,
        $.block,
        ";",
      ),

    channel_table_statement: ($) =>
      seq("table", field("table_name", $.identifier), ";"),

    channel_keep_filtered_statement: ($) =>
      seq(
        "import",
        "keep",
        "filtered",
        optional(
          field("switch_value", choice($.identifier, $.number, $.raw_token)),
        ),
        ";",
      ),

    channel_limit_statement: ($) =>
      seq(
        field("direction", choice("import", "receive", "export")),
        "limit",
        field(
          "limit_value",
          choice("off", $.number, $.identifier, $.raw_token),
        ),
        optional(
          seq(
            "action",
            field("limit_action", choice($.identifier, $.raw_token)),
          ),
        ),
        ";",
      ),

    channel_debug_statement: ($) =>
      seq(
        "debug",
        field(
          "debug_clause",
          repeat1(
            choice(
              $.identifier,
              $.number,
              $.raw_token,
              $.string,
              "all",
              "off",
              ",",
              "{",
              "}",
            ),
          ),
        ),
        ";",
      ),

    import_statement: ($) =>
      choice(
        seq(
          "import",
          field(
            "clause",
            choice(
              $.all_clause,
              $.none_clause,
              $.where_clause,
              $.filter_name_clause,
              $.generic_clause,
            ),
          ),
          ";",
        ),
        seq("import", field("clause", $.filter_block_clause)),
      ),

    export_statement: ($) =>
      choice(
        seq(
          "export",
          field(
            "clause",
            choice(
              $.all_clause,
              $.none_clause,
              $.where_clause,
              $.filter_name_clause,
              $.generic_clause,
            ),
          ),
          ";",
        ),
        seq("export", field("clause", $.filter_block_clause)),
      ),

    all_clause: () => "all",

    none_clause: () => "none",

    where_clause: ($) =>
      seq("where", field("where_expression", $.simple_expression)),

    filter_name_clause: ($) =>
      seq("filter", field("filter_name", $.identifier)),

    filter_block_clause: ($) => seq("filter", field("filter_block", $.block)),

    generic_clause: ($) =>
      repeat1(
        choice(
          $.string,
          $.number,
          $._network_literal,
          $.set_literal,
          alias($._group, $.expression_atom),
          ",",
          $.identifier,
          $.raw_token,
          $.block,
        ),
      ),

    phrase_clause: ($) =>
      repeat1(
        choice(
          $._statement_atom,
          $.flow_literal,
          ",",
          ":",
          "..",
          $.phrase_operator,
        ),
      ),

    phrase_operator: () => token(choice("!", ...binaryLevels.flat())),

    if_statement: ($) =>
      prec.right(
        seq(
          "if",
          optional(field("condition", $.phrase_clause)),
          "then",
          field("consequence", $.inline_statement),
          optional(seq("else", field("alternative", $.inline_statement))),
        ),
      ),

    inline_statement: ($) =>
      choice(
        $.block,
        $.if_statement,
        $.accept_statement,
        $.reject_statement,
        $.return_statement,
        $.expression_statement,
      ),

    accept_statement: ($) =>
      seq(
        "accept",
        optional(field("message", commaSep1($.simple_expression))),
        ";",
      ),

    accept_option_statement: ($) =>
      choice(
        seq(
          "accept",
          repeat1(choice("ipv4", "ipv6", "direct", "multihop")),
          ";",
        ),
        seq(
          "accept",
          field("time_bound", choice("from", "to")),
          field(
            "time_value",
            choice($.string, $.number, $.identifier, $.raw_token),
          ),
          ";",
        ),
      ),

    reject_statement: ($) =>
      seq(
        "reject",
        optional(field("message", commaSep1($.simple_expression))),
        ";",
      ),

    return_statement: ($) =>
      seq("return", optional(field("value", $.phrase_clause)), ";"),

    case_statement: ($) =>
      seq(
        "case",
        optional(field("subject", $.phrase_clause)),
        field("body", $.block),
      ),

    expression_statement: ($) =>
      prec.right(
        choice(
          seq(
            $.phrase_clause,
            field("body", choice($.block, $.comma_block)),
            optional(";"),
          ),
          seq($.phrase_clause, ";"),
        ),
      ),

    _statement_atom: ($) =>
      choice(
        alias($._group, $.expression_atom),
        $.string,
        $.number,
        $._network_literal,
        $.empty_literal,
        alias(token(prec(1, seq(prefixStart, tokenPart))), $.prefix_candidate),
        $.function_call,
        $.member_expression,
        $.set_literal,
        "filter",
        $._symbol,
        $.raw_token,
      ),

    simple_expression: ($) =>
      choice($.binary_expression, $.unary_expression, $.expression_atom),

    binary_expression: ($) =>
      choice(
        ...binaryLevels.map((operators, level) =>
          prec.left(
            level + 1,
            seq(
              field("left", $.simple_expression),
              field("operator", choice(...operators)),
              field("right", $.simple_expression),
            ),
          ),
        ),
      ),

    unary_expression: ($) =>
      prec(6, seq(choice("!", "-"), field("value", $.simple_expression))),

    expression_atom: ($) =>
      choice(
        $.flow_literal,
        $.function_call,
        $.member_expression,
        $.set_literal,
        $.literal_expression,
        $._symbol,
        $._group,
      ),

    _group: ($) =>
      seq(
        "(",
        choice(
          $.simple_expression,
          seq(
            $._tuple_item,
            ",",
            $._tuple_item,
            optional(seq(",", $._tuple_item)),
          ),
          $._unknown_community,
        ),
        ")",
      ),

    // Share these parse states across all contexts that accept a group.
    _unknown_community: ($) =>
      seq(
        "unknown",
        $.number,
        ",",
        $.simple_expression,
        ",",
        $.simple_expression,
      ),

    _tuple_item: ($) =>
      choice(
        "*",
        seq($.simple_expression, optional(seq("..", $.simple_expression))),
      ),

    function_call: ($) =>
      prec(
        1,
        seq(
          field(
            "name",
            choice($._symbol, $.member_expression, "filter", "defined"),
          ),
          "(",
          optional(commaSep1($.simple_expression)),
          ")",
        ),
      ),

    member_expression: ($) =>
      prec(
        7,
        seq(
          field(
            "object",
            choice(
              $.identifier,
              $.function_call,
              $._network_literal,
              $.string,
              $.empty_literal,
              alias($._group, $.expression_atom),
            ),
          ),
          repeat1(seq(".", field("member", $.identifier))),
        ),
      ),

    // A bare flow4 or flow6 block starts a channel. After a route, an
    // assignment or a return, the same keywords introduce a network value.
    flow_literal: ($) =>
      prec(
        -1,
        seq(
          field("family", choice("flow4", "flow6")),
          field("body", alias($._flow_block, $.block)),
        ),
      ),

    _flow_block: ($) => seq("{", repeat($.flow_component), "}"),

    flow_component: ($) =>
      seq(field("name", $.identifier), field("value", $.phrase_clause), ";"),

    path_mask: ($) =>
      seq(
        "=",
        repeat(
          choice(
            seq($.number, optional(seq("..", $.number))),
            $.range_literal,
            $._symbol,
            $.set_literal,
            "*",
            "?",
            "+",
            alias($._group, $.expression_atom),
          ),
        ),
        "=",
      ),

    set_literal: ($) =>
      seq(
        "[",
        choice(
          $.path_mask,
          repeat(
            choice(
              $.string,
              $.range_literal,
              $.number,
              $._network_literal,
              $.prefix_candidate,
              $.identifier,
              $.raw_token,
              ",",
              "..",
              "+",
              "-",
              "{",
              "}",
              "*",
              alias($._group, $.expression_atom),
            ),
          ),
        ),
        "]",
      ),

    literal_expression: ($) =>
      choice(
        $.string,
        $.number,
        $._network_literal,
        $.empty_literal,
        $.bool_literal,
      ),

    bool_literal: () => choice("true", "false"),
  },
});
