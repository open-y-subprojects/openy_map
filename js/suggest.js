/**
 * @file
 * Location name suggestions for the map search field.
 *
 * An ARIA combobox with a listbox popup, following the W3C APG pattern
 * "Editable combobox with list autocomplete".
 */

(function (Drupal) {

  'use strict';

  const MIN_LENGTH = 3;
  const instances = new WeakMap();
  let lastId = 0;

  /**
   * Names that contain the term, ignoring case, as the earlier widget matched.
   */
  function filterNames(names, term) {
    const needle = term.toLowerCase();
    return names.filter((name) => name.toLowerCase().includes(needle));
  }

  /**
   * Builds the announcement for the number of suggestions.
   */
  function announcement(count) {
    if (count === 0) {
      return Drupal.t('No search results.');
    }
    return Drupal.formatPlural(
      count,
      '1 result is available, use up and down arrow keys to navigate.',
      '@count results are available, use up and down arrow keys to navigate.'
    );
  }

  /**
   * A suggestion list bound to one text input.
   */
  class Suggest {

    constructor(input, names, onChoose) {
      lastId += 1;
      this.input = input;
      this.names = names;
      this.onChoose = onChoose;
      this.options = [];
      this.active = -1;
      this.list = this.createList(`openy-map-suggest-${lastId}`);
      this.status = this.createStatus();
      this.prepareInput();
      this.bind();
    }

    createList(id) {
      const list = document.createElement('ul');
      list.id = id;
      list.className = 'openy-map-suggest';
      list.setAttribute('role', 'listbox');
      list.hidden = true;
      // Keep the focus in the input when the list is clicked.
      list.addEventListener('mousedown', (event) => event.preventDefault());
      document.body.appendChild(list);
      return list;
    }

    createStatus() {
      const status = document.createElement('div');
      status.className = 'visually-hidden';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      document.body.appendChild(status);
      return status;
    }

    prepareInput() {
      this.input.setAttribute('role', 'combobox');
      this.input.setAttribute('aria-autocomplete', 'list');
      this.input.setAttribute('aria-expanded', 'false');
      this.input.setAttribute('aria-controls', this.list.id);
      this.input.setAttribute('autocomplete', 'off');
    }

    bind() {
      this.input.addEventListener('input', () => this.update());
      this.input.addEventListener('keydown', (event) => this.onKeydown(event));
      this.input.addEventListener('blur', () => this.close());
      window.addEventListener('resize', () => this.place());
    }

    onKeydown(event) {
      const handlers = {
        ArrowDown: () => this.move(1),
        ArrowUp: () => this.move(-1),
        Enter: () => this.chooseActive(),
        Escape: () => this.close(),
      };
      const handler = handlers[event.key];
      // Every handler returns true when it used the key.
      if (handler && !this.list.hidden && handler()) {
        event.preventDefault();
      }
    }

    /**
     * Shows the names that match the field value, if it is long enough.
     */
    update() {
      const term = this.input.value;
      if (term.length < MIN_LENGTH) {
        this.close();
        this.status.textContent = '';
        return;
      }
      this.render(filterNames(this.names, term));
    }

    render(matches) {
      this.list.replaceChildren(...matches.map((name, index) => this.createOption(name, index)));
      this.options = [...this.list.children];
      this.status.textContent = announcement(matches.length);
      this.setActive(-1);
      if (matches.length === 0) {
        this.close();
        return;
      }
      this.open();
    }

    createOption(name, index) {
      const option = document.createElement('li');
      option.id = `${this.list.id}-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.textContent = name;
      option.addEventListener('click', () => this.choose(name));
      return option;
    }

    open() {
      this.list.hidden = false;
      this.input.setAttribute('aria-expanded', 'true');
      this.place();
    }

    close() {
      this.list.hidden = true;
      this.input.setAttribute('aria-expanded', 'false');
      this.setActive(-1);
    }

    /**
     * Puts the list under the input.
     */
    place() {
      if (this.list.hidden) {
        return;
      }
      const box = this.input.getBoundingClientRect();
      this.list.style.left = `${box.left + window.scrollX}px`;
      this.list.style.top = `${box.bottom + window.scrollY}px`;
      this.list.style.minWidth = `${box.width}px`;
    }

    /**
     * Moves the active option by one; returns true as the key is used.
     */
    move(step) {
      const count = this.options.length;
      if (step > 0) {
        this.setActive(this.active + 1 < count ? this.active + 1 : 0);
        return true;
      }
      this.setActive(this.active > 0 ? this.active - 1 : count - 1);
      return true;
    }

    setActive(index) {
      this.options.forEach((option, i) => {
        option.setAttribute('aria-selected', i === index ? 'true' : 'false');
      });
      this.active = index;
      if (index < 0) {
        this.input.removeAttribute('aria-activedescendant');
        return;
      }
      this.input.setAttribute('aria-activedescendant', this.options[index].id);
      this.options[index].scrollIntoView({ block: 'nearest' });
    }

    /**
     * Chooses the active option; returns true when there was one.
     */
    chooseActive() {
      if (this.active < 0) {
        return false;
      }
      this.choose(this.options[this.active].textContent);
      return true;
    }

    choose(name) {
      this.input.value = name;
      this.close();
      this.status.textContent = '';
      this.onChoose(name);
    }
  }

  /**
   * Location name suggestions for a map search field.
   *
   * @namespace
   */
  Drupal.openyMapSuggest = {

    /**
     * Adds suggestions to a text input.
     *
     * @param {HTMLInputElement} input
     *   The search field.
     * @param {string[]} names
     *   The names to suggest.
     * @param {function} onChoose
     *   Called with the chosen name.
     */
    attach(input, names, onChoose) {
      if (!input) {
        return;
      }
      const instance = instances.get(input);
      if (instance) {
        instance.names = names;
        instance.onChoose = onChoose;
        return;
      }
      instances.set(input, new Suggest(input, names, onChoose));
    },
  };

})(Drupal);
