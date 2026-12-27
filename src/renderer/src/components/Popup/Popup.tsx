import { AppContext, createVNode, nextTick, render, VNode } from 'vue';
import PopupUI from './PopupComponent.vue';

export interface PopupOptions {
	message: string,
	level?: 0 | 1 | 2 | 3,	// 白 | 绿 | 黄 | 红
}

interface Instance {
	vnode: VNode;
	DOM: HTMLElement;
	id: number;
}

const instances: Instance[] = [];
let seed = 0;

let container: HTMLDivElement;
if (typeof document !== 'undefined') {
	container = document.createElement('div');
	document.body.appendChild(container);
}

const Popup = function (options: PopupOptions) {
	if (!options.level) {
		options.level = 0;
	}
	const id = seed++;

	const DOM = document.createElement('div');
	container.appendChild(DOM);
	const vnode = createVNode(PopupUI, {
		message: options.message,
		level: options.level ?? 0,
		verticalOffset: 0,
		index: instances.length,
		onWillClose: (isUserInteraction?: boolean) => handleOnWillClose(id, isUserInteraction),
		onClose: () => {
			render(null, DOM);
			container.removeChild(DOM);
		},
	});
	render(vnode, DOM);
	const instance = { id, vnode, DOM };
	instances.unshift(instance);
	// DOM 渲染完成
	nextTick(reCalcVerticalOffset);
	return instance;
}

function handleOnWillClose(id: number, isUserInteraction?: boolean) {
	let index = instances.findIndex((item) => item.id === id);
	if (index < 0) {
		return;
	}
	instances.splice(index, 1);
	setTimeout(() => {
		reCalcVerticalOffset();
	}, isUserInteraction ? 0 : 300);
}

function reCalcVerticalOffset() {
	for (let i = 0, totalHeight = 0; i < instances.length; i++) {
		let instance = instances[i];
		if (!instance?.vnode?.component) {
			continue;
		}
		instance.vnode.component.props.index = i;
		instance.vnode.component.props.verticalOffset = totalHeight;
		const childHeight = instance.DOM.firstElementChild?.clientHeight ?? 0;
		totalHeight += childHeight + 16;
	}
}

export default Popup;
