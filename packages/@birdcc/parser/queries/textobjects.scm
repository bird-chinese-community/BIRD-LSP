(comment)+ @comment.around

(function_declaration
  body: (block "{" (_)* @function.inside "}")) @function.around

(filter_declaration
  body: (block "{" (_)* @function.inside "}")) @function.around

(protocol_declaration
  body: (block "{" (_)* @class.inside "}")) @class.around

(template_declaration
  body: (block "{" (_)* @class.inside "}")) @class.around
