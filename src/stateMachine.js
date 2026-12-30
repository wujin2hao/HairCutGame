export const STATE = Object.freeze({
  GESTURING: 'GESTURING',
  SETTING_GUIDE: 'SETTING_GUIDE',
  AIMING: 'AIMING',
  SELFIE: 'SELFIE',
  RESULT: 'RESULT',
});

/** 每个状态：{ enter?, update?, exit?, handleInput? }。更新与输入只会到达当前状态。 */
export class StateMachine {
  constructor(states, onChange = () => {}) {
    this.states = states;
    this.onChange = onChange;
    this.current = null;
  }

  transitionTo(next) {
    if (!this.states[next]) throw new Error(`未知状态: ${next}`);
    if (this.current) this.states[this.current].exit?.();
    this.current = next;
    this.onChange(next);
    this.states[next].enter?.();
  }

  update(dt) { this.states[this.current]?.update?.(dt); }

  handleInput(input) { this.states[this.current]?.handleInput?.(input); }
}
