import React from 'react';

// A text with the found places marked. `ranges` are [from, to] pairs in `text` (see findRanges in services/search.js).
function HighlightedText({ text, ranges }) {
  const parts = [];
  let position = 0;
  ranges.forEach(([from, to], index) => {
    if (from > position) parts.push(text.slice(position, from));
    parts.push(<mark className="search-hit" key={index}>{text.slice(from, to)}</mark>);
    position = to;
  });
  if (position < text.length) parts.push(text.slice(position));
  return <>{parts}</>;
}

export default HighlightedText;
